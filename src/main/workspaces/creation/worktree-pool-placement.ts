import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import type { CreateWorktreeArgs } from '../../../shared/worktree/create-types'
import { worktreeRecycleSettings } from '../../../shared/worktree/recycle/worktree-recycle-types'
import {
  areWorktreePathsEqual,
  isWorktreePathDescendant
} from '../../git/worktrees/catalog/worktree-path-comparison'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import {
  getRemovablePoolRuntimeState,
  type RemovablePoolRuntimeEntry
} from '../recycle/removable-pool-runtime-state'
import {
  nativeRecycleHostGate,
  type RecycleHostSettings
} from '../recycle/worktree-recycle-host-setting'
import {
  MAX_RECYCLED_SLOT_INDEX,
  RECYCLED_WORKSPACE_SLOT_PREFIX
} from '../recycle/worktree-recycle-slot-state'
import { readExternalRecycleEntries } from '../recycle/worktree-recycle-external-journal'
import type { RemovablePoolVolumeState } from '../recycle/removable-pool-probe'
import type { WorktreeCreatePathClaim } from './worktree-create-in-flight'

export type WorktreePoolKey = 'local' | `external:${string}`

export type FrozenWorktreePoolPlacement = {
  readonly poolKey: WorktreePoolKey
  readonly tier: 'local' | 'external'
  readonly poolId?: string
  readonly volumeUuid?: string
  readonly mountPath?: string
  readonly root: string
  readonly nest: boolean
  readonly epoch: number
  readonly configRevision: number
  readonly canReuse: boolean
  readonly allowPreparation: boolean
  readonly allowCowTemplate: boolean
  readonly fixedSlotNaming: boolean
}

export function hasDualTierRecycleConfig(repo: Pick<Repo, 'worktreeRecycle'>): boolean {
  return Boolean(repo.worktreeRecycle?.externalPool)
}

export type ResolveWorktreePoolPlacementArgs = {
  repo: Repo
  localRoot: string
  localNest: boolean
  hostSettings: RecycleHostSettings
  wslDistro?: string
  branchIntent?: CreateWorktreeArgs['branchIntent']
  multiMember?: boolean
  sparse?: boolean
  checkoutExistingBranch?: boolean
  hasPushTarget?: boolean
  /** When true, offline external volume throws instead of falling back to local. */
  requireExternal?: boolean
  /** Optional explicit volume state override (defaults to runtime registry). */
  volumeState?: Pick<RemovablePoolRuntimeEntry, 'state' | 'mountEpoch' | 'reason'>
  platform?: NodeJS.Platform
  configRevision?: number
}

function assertLocalFallbackResident(
  localRoot: string,
  externalMountPath: string,
  externalRootPath: string
): void {
  if (
    areWorktreePathsEqual(localRoot, externalMountPath) ||
    isWorktreePathDescendant(localRoot, externalMountPath) ||
    areWorktreePathsEqual(localRoot, externalRootPath) ||
    isWorktreePathDescendant(localRoot, externalRootPath)
  ) {
    throw new Error(
      `Local fallback workspace root (${localRoot}) cannot reside inside the external APFS volume (${externalMountPath}).`
    )
  }
}

/**
 * Freeze placement before naming, path claiming, or any preparation/CoW work.
 * Shared across desktop UI (`createLocalWorktree`) and runtime/CLI/Bot (`createRuntimeLocalManagedWorktree`).
 */
export function resolveWorktreePoolPlacement(
  args: ResolveWorktreePoolPlacementArgs
): FrozenWorktreePoolPlacement {
  const { repo, localRoot, localNest, hostSettings } = args
  const platform = args.platform ?? process.platform
  const settings = worktreeRecycleSettings(repo.worktreeRecycle)
  const external = settings.externalPool
  const dualConfigured = Boolean(external)
  const configRevision = args.configRevision ?? 1
  const hostGate = nativeRecycleHostGate(
    repo,
    args.wslDistro ? { wslDistro: args.wslDistro } : {},
    hostSettings
  )

  const reuseEligibleShape =
    !args.multiMember &&
    !args.sparse &&
    !args.checkoutExistingBranch &&
    !args.hasPushTarget &&
    (args.branchIntent === undefined || args.branchIntent === 'create-new')

  const localCanReuse =
    reuseEligibleShape &&
    settings.enabled &&
    settings.idleLimit > 0 &&
    hostGate === 'enabled' &&
    !isWslUncPath(localRoot)

  const externalCandidateHostEligible =
    platform === 'darwin' &&
    !args.wslDistro &&
    !args.multiMember &&
    !isFolderRepo(repo) &&
    getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
    !isWslUncPath(localRoot)

  if (!external || !external.enabled || hostGate !== 'enabled' || !externalCandidateHostEligible) {
    if (args.requireExternal) {
      throw new Error(
        'External APFS pool is not enabled or not supported for this workspace request.'
      )
    }
    return {
      poolKey: 'local',
      tier: 'local',
      root: localRoot,
      nest: localNest,
      epoch: 0,
      configRevision,
      canReuse: localCanReuse,
      // Dual-tier projects keep unprepared/CoW materialization disabled to prevent mismatched roots.
      allowPreparation: !dualConfigured,
      allowCowTemplate: !dualConfigured,
      fixedSlotNaming: false
    }
  }

  const runtime = args.volumeState ?? getRemovablePoolRuntimeState(repo.id, external.poolId)
  const state: RemovablePoolVolumeState = runtime?.state ?? 'unknown'
  const epoch = runtime?.mountEpoch ?? 0

  if (state === 'online') {
    return {
      poolKey: `external:${external.poolId}`,
      tier: 'external',
      poolId: external.poolId,
      volumeUuid: external.volumeUuid,
      mountPath: external.mountPath,
      root: external.rootPath,
      // External rootPath is already the dedicated project pool root; never append repo basename.
      nest: false,
      epoch,
      configRevision,
      canReuse: reuseEligibleShape && settings.enabled && external.idleLimit > 0,
      allowPreparation: false,
      allowCowTemplate: false,
      // Exact-name requests must not silently rename the target path to reuse-workspace-N.
      fixedSlotNaming: args.branchIntent !== 'create-exact'
    }
  }

  if (state === 'absent') {
    if (args.requireExternal) {
      throw new Error(
        `External APFS pool "${external.poolId}" is offline and this request explicitly requires external placement.`
      )
    }
    assertLocalFallbackResident(localRoot, external.mountPath, external.rootPath)
    return {
      poolKey: 'local',
      tier: 'local',
      root: localRoot,
      nest: localNest,
      epoch,
      configRevision,
      canReuse: localCanReuse,
      allowPreparation: false,
      allowCowTemplate: false,
      fixedSlotNaming: false
    }
  }

  // Abnormal (`blocked`, `unknown`, `probing`, `draining`, `unmounting`) volumes never silently switch tier.
  throw new Error(
    runtime?.reason ??
      `External APFS pool "${external.poolId}" is currently ${state}; refusing silent fallback to local storage.`
  )
}

/**
 * Allocate and claim the lowest available fixed `reuse-workspace-<N>` slot directory name
 * inside an online external pool root so newly expanded external slots never require `worktree move`.
 */
export function allocateExternalFixedSlotName(args: {
  rootPath: string
  directory?: string
  repoId: string
  pathClaim: WorktreeCreatePathClaim
  isReservedPath?: (candidatePath: string) => boolean
  existingPaths?: readonly string[]
}): { slotName: string; slotPath: string } {
  const existingSet = new Set(args.existingPaths ?? [])
  const externalEntries = args.directory ? readExternalRecycleEntries(args.directory) : []

  for (let index = 1; index <= MAX_RECYCLED_SLOT_INDEX; index += 1) {
    const slotName = `${RECYCLED_WORKSPACE_SLOT_PREFIX}${index}`
    const slotPath = join(args.rootPath, slotName)
    if (existsSync(slotPath)) {
      continue
    }
    if (
      [...existingSet].some((existing) => areWorktreePathsEqual(existing, slotPath)) ||
      externalEntries.some(
        (row) =>
          row.scope.repoId === args.repoId &&
          row.phase !== 'evicted' &&
          (areWorktreePathsEqual(row.checkout.path, slotPath) ||
            areWorktreePathsEqual(row.checkout.physicalPath, slotPath))
      ) ||
      args.isReservedPath?.(slotPath)
    ) {
      continue
    }
    if (args.pathClaim.claim(slotPath)) {
      if (existsSync(slotPath)) {
        args.pathClaim.release()
        continue
      }
      return { slotName, slotPath }
    }
  }
  throw new Error(`Could not allocate a free reuse-workspace slot in ${args.rootPath}.`)
}
