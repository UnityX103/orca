import type {
  WorktreeRecycleHostOccupancy,
  WorktreeRecycleHostOccupancyReply,
  WorktreeRecycleOccupyingProcess,
  WorktreeRecycleTerminateOccupancyApproval
} from './worktree-recycle-occupancy'

export type {
  WorktreeRecycleHostOccupancy,
  WorktreeRecycleHostOccupancyReply,
  WorktreeRecycleOccupyingProcess,
  WorktreeRecycleTerminateOccupancyApproval
}

export type WorktreeRecyclePaths = { keep: string[]; clean: string[] }

export const WORKTREE_RECYCLE_EXTERNAL_IDLE_LIMIT_DEFAULT = 5

export type WorktreeRecycleExternalPoolSettings = {
  enabled: boolean
  poolId: string
  volumeUuid: string
  mountPath: string
  rootPath: string
  /** Decimal string encoding of the bound root directory inode. */
  rootFileId: string
  /** Decimal string encoding of the bound root directory birth time in nanoseconds. */
  rootBirthNs: string
  idleLimit: number
  cleanupOrder?: 'oldest' | 'newest'
}

export type WorktreeRecycleSettings = {
  enabled: boolean
  idleLimit: number
  cleanupOrder: 'oldest' | 'newest'
  ruleScript: string
  paths?: WorktreeRecyclePaths
  externalPool?: WorktreeRecycleExternalPoolSettings
}

export type WorktreeRecycleHostStatus = {
  gate: 'enabled' | 'disabled' | 'unsupported'
  source: 'profile' | 'environment' | 'default'
}

export type WorktreeRecycleAvailability = {
  hostGate: 'enabled' | 'disabled' | 'unsupported'
  projectEnabled: boolean
  idleLimit: number
  scriptFallback?: 'local' | 'yaml' | 'none' | 'unknown'
}

export function normalizeWorktreeRecycleExternalPoolSettings(
  external: Partial<WorktreeRecycleExternalPoolSettings> | undefined
): WorktreeRecycleExternalPoolSettings | undefined {
  if (!external) {
    return undefined
  }
  const idleLimit =
    external.idleLimit === undefined
      ? WORKTREE_RECYCLE_EXTERNAL_IDLE_LIMIT_DEFAULT
      : external.idleLimit
  return {
    enabled: external.enabled === true,
    poolId: typeof external.poolId === 'string' ? external.poolId.trim() : '',
    volumeUuid:
      typeof external.volumeUuid === 'string' ? external.volumeUuid.trim().toUpperCase() : '',
    mountPath: typeof external.mountPath === 'string' ? external.mountPath.trim() : '',
    rootPath: typeof external.rootPath === 'string' ? external.rootPath.trim() : '',
    rootFileId: typeof external.rootFileId === 'string' ? external.rootFileId.trim() : '',
    rootBirthNs: typeof external.rootBirthNs === 'string' ? external.rootBirthNs.trim() : '',
    idleLimit,
    ...(external.cleanupOrder === 'oldest' || external.cleanupOrder === 'newest'
      ? { cleanupOrder: external.cleanupOrder }
      : {})
  }
}

export function worktreeRecycleSettings(
  settings: Partial<WorktreeRecycleSettings> | undefined
): WorktreeRecycleSettings {
  const limit = settings?.idleLimit
  const externalPool = normalizeWorktreeRecycleExternalPoolSettings(settings?.externalPool)
  return {
    enabled: settings?.enabled === true,
    idleLimit: typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 0 ? limit : 2,
    cleanupOrder: settings?.cleanupOrder === 'newest' ? 'newest' : 'oldest',
    ruleScript: typeof settings?.ruleScript === 'string' ? settings.ruleScript.trim() : '',
    ...(settings?.paths !== undefined ? { paths: settings.paths } : {}),
    ...(externalPool !== undefined ? { externalPool } : {})
  }
}

export const WORKTREE_RECYCLE_LOCK_PREFIX = 'orca:recycle:'
export const WORKTREE_RECYCLE_EXTERNAL_LOCK_PREFIX = 'orca:removable:'
export const WORKTREE_RECYCLE_ESTIMATE_LIMIT = 4

export function isRecycledCheckoutHidden(worktree: {
  locked?: boolean
  lockReason?: string
}): boolean {
  return (
    worktree.locked === true &&
    worktree.lockReason?.startsWith(WORKTREE_RECYCLE_LOCK_PREFIX) === true
  )
}

export function isRemovablePoolLockReason(lockReason: string | undefined): boolean {
  return (
    typeof lockReason === 'string' && lockReason.startsWith(WORKTREE_RECYCLE_EXTERNAL_LOCK_PREFIX)
  )
}

export type WorktreePoolSelection = { id: string; generation: number; poolKey?: string }

export type WorktreePoolDirectory = WorktreePoolSelection & {
  path: string
  root: string
  poolKey?: string
  createdAt: number
  branch: string
  baseCommit: string
  state: 'idle' | 'pending'
  diagnostic?: string
  estimatedBytes?: number
}

export type WorktreePoolStatus = {
  poolKey?: string
  enabled: boolean
  limit: number
  excess: number
  directories: WorktreePoolDirectory[]
  suggested: WorktreePoolSelection[]
}

export type WorktreePoolView = WorktreePoolStatus & {
  available: boolean
  preview: string
  externalPools?: WorktreePoolStatus[]
}
export type WorktreePoolCleanup = {
  repoId: string
  poolKey?: string
  preview: string
  selected: WorktreePoolSelection[]
}

export type WorktreePoolCleanupResult = {
  pool: WorktreePoolStatus
  failures: { path: string; reason: string }[]
}

export type WorktreeRecycleRequest = {
  worktreeId: string
  hostId?: string
  expectedInstanceId: string
  approvedRuleHash?: string
  expectedRuleHash: string
  terminateOccupancyApproval?: WorktreeRecycleTerminateOccupancyApproval
}

export type WorktreeRecycleResult = {
  worktreeId: string
  clean: string[]
  pool: WorktreePoolStatus
}

export type WorktreeRecycleRuleSource =
  | { source: 'paths'; paths: WorktreeRecyclePaths; hash: string }
  | { source: 'local'; script: string; hash: string }
  | { source: 'yaml'; script: string; hash: string }
