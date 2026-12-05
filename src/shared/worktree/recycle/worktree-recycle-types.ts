export type WorktreeRecycleSettings = {
  enabled: boolean
  idleLimit: number
  cleanupOrder: 'oldest' | 'newest'
  ruleScript: string
}

export type WorktreeRecycleAvailability = {
  hostGate: 'enabled' | 'disabled' | 'unsupported'
  projectEnabled: boolean
  idleLimit: number
}

export function worktreeRecycleSettings(
  settings: Partial<WorktreeRecycleSettings> | undefined
): WorktreeRecycleSettings {
  const limit = settings?.idleLimit
  return {
    enabled: settings?.enabled === true,
    idleLimit: typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 0 ? limit : 2,
    cleanupOrder: settings?.cleanupOrder === 'newest' ? 'newest' : 'oldest',
    ruleScript: typeof settings?.ruleScript === 'string' ? settings.ruleScript.trim() : ''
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
}

export type WorktreeRecycleResult = {
  worktreeId: string
  clean: string[]
  pool: WorktreePoolStatus
}

export type WorktreeRecycleRuleSource =
  | { source: 'local'; script: string }
  | { source: 'yaml'; script: string; hash: string }
