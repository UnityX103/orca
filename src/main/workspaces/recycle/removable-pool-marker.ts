import { randomBytes } from 'node:crypto'
import { lstat, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  WORKTREE_RECYCLE_EXTERNAL_IDLE_LIMIT_DEFAULT,
  type WorktreeRecycleExternalPoolSettings
} from '../../../shared/worktree/recycle/worktree-recycle-types'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import { containsPath, getPathOps } from '../removal/worktree-removal-home-guard'
import {
  isAbsentFilesystemCode,
  probeDiskutilVolumeInfo,
  validateDiskutilEligibility,
  verifyRemovablePathChain,
  type DiskutilInfoRunner,
  type DiskutilVolumeInfo,
  type RemovablePoolBlockReason
} from './removable-pool-diskutil'

export const REMOVABLE_POOL_MARKER_FILE = '.orca-removable-pool-v1.json'

const rootMarkerShape = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    poolId: z.string().min(1).max(64),
    volumeUuid: z.string().min(8).max(64),
    repoId: z.string().min(1),
    ownerToken: z.string().min(16).max(128),
    commonDirIdentity: z.string().min(1),
    commonDirPath: z.string().min(1),
    createdAt: z.number().finite()
  })
)

export type RemovablePoolRootMarker = z.infer<typeof rootMarkerShape>

export function generateRemovablePoolOwnerToken(): string {
  return randomBytes(24).toString('hex')
}

export async function readRemovablePoolRootMarker(
  rootPath: string
): Promise<RemovablePoolRootMarker | null> {
  const markerPath = join(rootPath, REMOVABLE_POOL_MARKER_FILE)
  try {
    const stat = await lstat(markerPath, { bigint: true })
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 64 * 1024) {
      return null
    }
    return rootMarkerShape.parse(JSON.parse(await readFile(markerPath, 'utf8')))
  } catch {
    return null
  }
}

export async function verifyRemovablePoolRootMarker(args: {
  rootPath: string
  rootDev: bigint
  expectedPoolId: string
  expectedVolumeUuid: string
  expectedRepoId: string
  expectedOwnerToken: string
  expectedCommonDirIdentity: string
}): Promise<
  | { ok: true; marker: RemovablePoolRootMarker }
  | { ok: false; code: RemovablePoolBlockReason; reason: string }
> {
  const markerPath = join(args.rootPath, REMOVABLE_POOL_MARKER_FILE)
  let stat
  try {
    stat = await lstat(markerPath, { bigint: true })
  } catch (error) {
    const code = getErrorCode(error)
    if (isAbsentFilesystemCode(code)) {
      return {
        ok: false,
        code: 'marker-missing',
        reason: `Missing removable pool root marker at ${markerPath}.`
      }
    }
    return {
      ok: false,
      code: 'permission-denied',
      reason: `Cannot inspect removable pool root marker at ${markerPath}.`
    }
  }
  if (stat.isSymbolicLink()) {
    return {
      ok: false,
      code: 'marker-symlink',
      reason: `Removable pool marker must be a regular file, not a symbolic link: ${markerPath}.`
    }
  }
  if (!stat.isFile() || stat.dev !== args.rootDev || stat.size > 64 * 1024) {
    return {
      ok: false,
      code: 'marker-invalid',
      reason: `Removable pool marker is not a valid regular file on the bound volume: ${markerPath}.`
    }
  }
  let parsed: RemovablePoolRootMarker
  try {
    parsed = rootMarkerShape.parse(JSON.parse(await readFile(markerPath, 'utf8')))
  } catch {
    return {
      ok: false,
      code: 'marker-invalid',
      reason: `Removable pool marker JSON is malformed: ${markerPath}.`
    }
  }
  if (
    parsed.poolId !== args.expectedPoolId ||
    parsed.volumeUuid.toUpperCase() !== args.expectedVolumeUuid.toUpperCase() ||
    parsed.repoId !== args.expectedRepoId ||
    parsed.ownerToken !== args.expectedOwnerToken ||
    parsed.commonDirIdentity !== args.expectedCommonDirIdentity
  ) {
    return {
      ok: false,
      code: 'marker-mismatch',
      reason: `Removable pool marker ownership/binding does not match pool ${args.expectedPoolId}.`
    }
  }
  return { ok: true, marker: parsed }
}

function pathsNestOrEqual(a: string, b: string): boolean {
  const ops = getPathOps(a, b)
  return areWorktreePathsEqual(a, b) || containsPath(a, b, ops) || containsPath(b, a, ops)
}

export type BindRemovablePoolRootArgs = {
  poolId: string
  repoId: string
  repoPath: string
  commonDirPath: string
  commonDirIdentity: string
  localFallbackRoot: string
  mountPath: string
  rootPath: string
  ownerToken: string
  idleLimit?: number
  cleanupOrder?: 'oldest' | 'newest'
  existingBoundRoots?: readonly string[]
  registeredWorktreePaths?: readonly string[]
  platform?: NodeJS.Platform
  diskutilRunner?: DiskutilInfoRunner
}

/**
 * Exclusively bind an empty dedicated directory on an online macOS APFS external volume.
 * Never creates /Volumes shell paths, never overwrites existing markers, and leaves a
 * verifiable marker on disk if downstream config persistence fails.
 */
export async function bindRemovablePoolRoot(args: BindRemovablePoolRootArgs): Promise<{
  settings: WorktreeRecycleExternalPoolSettings
  marker: RemovablePoolRootMarker
  diskutil: DiskutilVolumeInfo
  rootDev: bigint
}> {
  const platform = args.platform ?? process.platform
  if (platform !== 'darwin') {
    throw new Error('Removable APFS recycle pools are supported only on macOS.')
  }
  const chain = await verifyRemovablePathChain(args.mountPath, args.rootPath)
  if (!chain.ok) {
    throw new Error(chain.reason)
  }

  const runDiskutil = args.diskutilRunner ?? probeDiskutilVolumeInfo
  const diskutil = await runDiskutil(chain.physicalMountPath)
  const volumeCheck = validateDiskutilEligibility(diskutil, chain.physicalMountPath)
  if (!volumeCheck.ok) {
    throw new Error(volumeCheck.reason)
  }

  const forbiddenPaths = [
    args.repoPath,
    args.commonDirPath,
    args.localFallbackRoot,
    ...(args.existingBoundRoots ?? []),
    ...(args.registeredWorktreePaths ?? [])
  ]
  for (const existingPath of forbiddenPaths) {
    if (pathsNestOrEqual(chain.physicalRootPath, existingPath)) {
      throw new Error(
        `External pool root ${chain.physicalRootPath} cannot overlap with ${existingPath}.`
      )
    }
  }

  const existingEntries = await readdir(chain.physicalRootPath)
  if (existingEntries.length > 0) {
    throw new Error(
      `External pool root ${chain.physicalRootPath} must be an empty dedicated directory on first binding.`
    )
  }

  const marker: RemovablePoolRootMarker = {
    version: 1,
    poolId: args.poolId,
    volumeUuid: volumeCheck.diskutil.volumeUuid,
    repoId: args.repoId,
    ownerToken: args.ownerToken,
    commonDirIdentity: args.commonDirIdentity,
    commonDirPath: args.commonDirPath,
    createdAt: Date.now()
  }
  const markerPath = join(chain.physicalRootPath, REMOVABLE_POOL_MARKER_FILE)
  await writeFile(markerPath, `${JSON.stringify(marker, null, 2)}\n`, {
    flag: 'wx',
    mode: 0o600,
    flush: true
  })

  const idleLimit = args.idleLimit ?? WORKTREE_RECYCLE_EXTERNAL_IDLE_LIMIT_DEFAULT
  const settings: WorktreeRecycleExternalPoolSettings = {
    enabled: true,
    poolId: args.poolId,
    volumeUuid: volumeCheck.diskutil.volumeUuid,
    mountPath: chain.physicalMountPath,
    rootPath: chain.physicalRootPath,
    rootFileId: chain.rootFileId,
    rootBirthNs: chain.rootBirthNs,
    idleLimit,
    ...(args.cleanupOrder !== undefined ? { cleanupOrder: args.cleanupOrder } : {})
  }

  return {
    settings,
    marker,
    diskutil: volumeCheck.diskutil,
    rootDev: chain.rootDev
  }
}
