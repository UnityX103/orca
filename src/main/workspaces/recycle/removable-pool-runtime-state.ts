import type { Repo } from '../../../shared/repository/repo-types'
import { splitWorktreeId } from '../../../shared/worktree/id'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import {
  isRemovablePoolLockReason,
  type WorktreeRecycleExternalPoolSettings
} from '../../../shared/worktree/recycle/worktree-recycle-types'
import {
  areWorktreePathsEqual,
  canonicalWorktreePath,
  isWorktreePathDescendant
} from '../../git/worktrees/catalog/worktree-path-comparison'
import {
  bumpWorktreeScanGeneration,
  clearWorktreeScanMountEpochsForTests,
  setWorktreeScanMountEpoch
} from '../../git/worktrees/catalog/worktree-scan-cache'
import { invalidateRegisteredWorktreeRootsForRepo } from '../authorized-roots/registered-worktree-roots-cache'
import type { RemovablePoolVolumeState } from './removable-pool-probe'
import { readExternalRecycleEntries } from './worktree-recycle-external-journal'

export type RemovablePoolRuntimeEntry = {
  repoId: string
  repoPath?: string
  poolId: string
  volumeUuid: string
  mountPath: string
  rootPath: string
  state: RemovablePoolVolumeState
  mountEpoch: number
  ownerToken?: string
  reason?: string
}

export type OfflineExternalWorkspaceBlocker = {
  blocked: true
  storageState: 'offline' | 'blocked' | 'unknown'
  storageReason: string
  poolId: string
  volumeUuid: string
  mountEpoch: number
}

const runtimeEntriesByKey = new Map<string, RemovablePoolRuntimeEntry>()
const mountEpochByRepoPath = new Map<string, number>()

function poolStateKey(repoId: string, poolId: string): string {
  return `${repoId}\0${poolId}`
}

export function setRemovablePoolRuntimeState(entry: RemovablePoolRuntimeEntry): void {
  const key = poolStateKey(entry.repoId, entry.poolId)
  const previous = runtimeEntriesByKey.get(key)
  runtimeEntriesByKey.set(key, { ...entry })
  if (entry.repoPath) {
    const repoKey = canonicalWorktreePath(entry.repoPath)
    mountEpochByRepoPath.set(repoKey, entry.mountEpoch)
    setWorktreeScanMountEpoch(entry.repoPath, entry.mountEpoch)
    if (previous?.state !== entry.state || previous?.mountEpoch !== entry.mountEpoch) {
      bumpWorktreeScanGeneration(entry.repoPath)
      invalidateRegisteredWorktreeRootsForRepo(entry.repoId)
    }
  }
}

export function getRemovablePoolRuntimeState(
  repoId: string,
  poolId: string
): RemovablePoolRuntimeEntry | undefined {
  return runtimeEntriesByKey.get(poolStateKey(repoId, poolId))
}

export function getRepoRemovableMountEpoch(repoPath: string): number {
  return mountEpochByRepoPath.get(canonicalWorktreePath(repoPath)) ?? 0
}

export function clearRemovablePoolRuntimeStateForTests(): void {
  runtimeEntriesByKey.clear()
  mountEpochByRepoPath.clear()
  clearWorktreeScanMountEpochsForTests()
}

export function removableVolumeStateToStorageState(
  state: RemovablePoolVolumeState
): 'online' | 'offline' | 'blocked' | 'unknown' {
  switch (state) {
    case 'online':
      return 'online'
    case 'blocked':
      return 'blocked'
    case 'unknown':
    case 'probing':
      return 'unknown'
    case 'absent':
    case 'draining':
    case 'unmounting':
      return 'offline'
  }
}

function defaultOfflineReason(state: RemovablePoolVolumeState, poolId: string): string {
  switch (state) {
    case 'blocked':
      return `External APFS pool "${poolId}" is blocked or mismatched.`
    case 'draining':
    case 'unmounting':
      return `External APFS pool "${poolId}" is draining for unmount.`
    case 'unknown':
    case 'probing':
      return `External APFS pool "${poolId}" availability has not been verified yet.`
    default:
      return `External APFS volume for pool "${poolId}" is currently offline.`
  }
}

function pathBelongsToExternalRoot(
  targetPath: string,
  externalPool: Pick<WorktreeRecycleExternalPoolSettings, 'rootPath'>
): boolean {
  return (
    areWorktreePathsEqual(targetPath, externalPool.rootPath) ||
    isWorktreePathDescendant(targetPath, externalPool.rootPath)
  )
}

/**
 * Determine whether a workspace/path belongs to a bound external APFS pool that is NOT currently online.
 * Startup defaults unknown pools to protected so zero external disk I/O or destructive pruning happens
 * until a verified online probe completes.
 */
export function getOfflineExternalWorkspaceBlocker(args: {
  repo?: Pick<Repo, 'id' | 'worktreeRecycle'>
  repos?: readonly Pick<Repo, 'id' | 'worktreeRecycle'>[]
  worktreeId?: string
  path?: string
  lockReason?: string
  meta?: Pick<WorktreeMeta, 'externalRecycleBinding'>
  directory?: string
}): OfflineExternalWorkspaceBlocker | null {
  const parsed = args.worktreeId ? splitWorktreeId(args.worktreeId) : null
  const targetPath = args.path ?? parsed?.worktreePath
  const repoId = args.repo?.id ?? parsed?.repoId

  const candidateRepos = args.repo
    ? [args.repo]
    : (args.repos ?? []).filter((candidate) => !repoId || candidate.id === repoId)

  for (const repo of candidateRepos) {
    const ext = repo.worktreeRecycle?.externalPool
    if (!ext) {
      continue
    }
    const matchesMeta = args.meta?.externalRecycleBinding?.poolId === ext.poolId
    const matchesPath = Boolean(targetPath && pathBelongsToExternalRoot(targetPath, ext))
    const matchesLock = Boolean(
      args.lockReason &&
      isRemovablePoolLockReason(args.lockReason) &&
      args.lockReason.startsWith(`orca:removable:${ext.poolId}:`)
    )
    const matchesJournal = Boolean(
      args.directory &&
      targetPath &&
      readExternalRecycleEntries(args.directory).some(
        (row) =>
          row.scope.repoId === repo.id &&
          row.scope.poolId === ext.poolId &&
          row.phase !== 'evicted' &&
          (areWorktreePathsEqual(row.checkout.path, targetPath) ||
            areWorktreePathsEqual(row.checkout.physicalPath, targetPath))
      )
    )
    if (!matchesMeta && !matchesPath && !matchesLock && !matchesJournal) {
      continue
    }
    const runtime = getRemovablePoolRuntimeState(repo.id, ext.poolId)
    const state = runtime?.state ?? 'unknown'
    if (state === 'online') {
      return null
    }
    const storageState = removableVolumeStateToStorageState(state)
    return {
      blocked: true,
      storageState: storageState === 'online' ? 'offline' : storageState,
      storageReason: runtime?.reason ?? defaultOfflineReason(state, ext.poolId),
      poolId: ext.poolId,
      volumeUuid: ext.volumeUuid,
      mountEpoch: runtime?.mountEpoch ?? 0
    }
  }

  // Fallback when caller has only meta or runtimeEntries (e.g. direct path check without Repo row).
  if (args.meta?.externalRecycleBinding && repoId) {
    const poolId = args.meta.externalRecycleBinding.poolId
    const runtime = getRemovablePoolRuntimeState(repoId, poolId)
    const state = runtime?.state ?? 'unknown'
    if (state !== 'online') {
      const storageState = removableVolumeStateToStorageState(state)
      return {
        blocked: true,
        storageState: storageState === 'online' ? 'offline' : storageState,
        storageReason: runtime?.reason ?? defaultOfflineReason(state, poolId),
        poolId,
        volumeUuid: runtime?.volumeUuid ?? '',
        mountEpoch: runtime?.mountEpoch ?? 0
      }
    }
  }

  if (targetPath) {
    for (const runtime of runtimeEntriesByKey.values()) {
      if (runtime.state === 'online') {
        continue
      }
      if (pathBelongsToExternalRoot(targetPath, runtime)) {
        const storageState = removableVolumeStateToStorageState(runtime.state)
        return {
          blocked: true,
          storageState: storageState === 'online' ? 'offline' : storageState,
          storageReason: runtime.reason ?? defaultOfflineReason(runtime.state, runtime.poolId),
          poolId: runtime.poolId,
          volumeUuid: runtime.volumeUuid,
          mountEpoch: runtime.mountEpoch
        }
      }
    }
  }

  return null
}

export class OfflineExternalWorkspaceError extends Error {
  readonly code = 'EXTERNAL_VOLUME_OFFLINE'
  readonly storageState: 'offline' | 'blocked' | 'unknown'
  readonly poolId: string

  constructor(blocker: OfflineExternalWorkspaceBlocker) {
    super(blocker.storageReason)
    this.name = 'OfflineExternalWorkspaceError'
    this.storageState = blocker.storageState
    this.poolId = blocker.poolId
  }
}

export function assertWorkspaceNotOfflineExternal(args: {
  repo?: Pick<Repo, 'id' | 'worktreeRecycle'>
  repos?: readonly Pick<Repo, 'id' | 'worktreeRecycle'>[]
  worktreeId?: string
  path?: string
  lockReason?: string
  meta?: Pick<WorktreeMeta, 'externalRecycleBinding'>
  directory?: string
}): void {
  const blocker = getOfflineExternalWorkspaceBlocker(args)
  if (blocker) {
    throw new OfflineExternalWorkspaceError(blocker)
  }
}
