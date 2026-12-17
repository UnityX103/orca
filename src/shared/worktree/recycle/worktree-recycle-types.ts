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

export type WorktreeRecycleSettings = {
  enabled: boolean
  idleLimit: number
  cleanupOrder: 'oldest' | 'newest'
  ruleScript: string
  paths?: WorktreeRecyclePaths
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

export function worktreeRecycleSettings(
  settings: Partial<WorktreeRecycleSettings> | undefined
): WorktreeRecycleSettings {
  const limit = settings?.idleLimit
  return {
    enabled: settings?.enabled === true,
    idleLimit: typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 0 ? limit : 2,
    cleanupOrder: settings?.cleanupOrder === 'newest' ? 'newest' : 'oldest',
    ruleScript: typeof settings?.ruleScript === 'string' ? settings.ruleScript.trim() : '',
    ...(settings?.paths !== undefined ? { paths: settings.paths } : {})
  }
}

export const WORKTREE_RECYCLE_LOCK_PREFIX = 'orca:recycle:'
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

export type WorktreePoolSelection = { id: string; generation: number }

export type WorktreePoolDirectory = WorktreePoolSelection & {
  path: string
  root: string
  createdAt: number
  branch: string
  baseCommit: string
  state: 'idle' | 'pending'
  diagnostic?: string
  estimatedBytes?: number
}

export type WorktreePoolStatus = {
  enabled: boolean
  limit: number
  excess: number
  directories: WorktreePoolDirectory[]
  suggested: WorktreePoolSelection[]
}

export type WorktreePoolView = WorktreePoolStatus & { available: boolean; preview: string }
export type WorktreePoolCleanup = {
  repoId: string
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
