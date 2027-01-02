export type PrepareEjectAction = 'keep-offline' | 'mark-done-recycle' | 'commit-and-push'

export type PrepareEjectErrorCode =
  | 'external_volume_offline'
  | 'external_volume_busy'
  | 'prepare_eject_stale'
  | 'prepare_eject_blocked'

export class PrepareEjectError extends Error {
  readonly code: PrepareEjectErrorCode
  readonly data?: Record<string, unknown>

  constructor(code: PrepareEjectErrorCode, message: string, data?: Record<string, unknown>) {
    super(message)
    this.name = 'PrepareEjectError'
    this.code = code
    this.data = data
  }
}

export type PrepareEjectOccupyingProcess = {
  pid: number
  name: string
}

export type PrepareEjectVolumeInfo = {
  volumeUuid: string
  volumeName?: string
  mountPath: string
  diskIdentifier?: string
  hasOtherMountedVolumesOnSameDisk: boolean
  otherMountedVolumePaths: string[]
  state: 'online' | 'draining' | 'unmounting' | 'absent' | 'blocked' | 'unknown' | 'probing'
  mountEpoch: number
}

export type PrepareEjectPoolSummary = {
  repoId: string
  repoDisplayName: string
  poolId: string
  rootPath: string
  idleLimit: number
  idleCount: number
  activeCount: number
  pendingCount: number
}

export type PrepareEjectWorkspacePreview = {
  worktreeId: string
  repoId: string
  repoDisplayName: string
  displayName: string
  poolId: string
  slotId: string
  path: string
  instanceId?: string
  branch: string
  head: string
  upstream?: string
  pushTarget?: string
  aheadCount?: number
  behindCount?: number
  stagedFiles: string[]
  unstagedFiles: string[]
  untrackedFiles: string[]
  ignoredCachePaths: string[]
  conflicted: boolean
  gitOperationInProgress?: string
  cacheBytesEstimate?: number
  unsavedWindows: string[]
  occupyingProcesses: PrepareEjectOccupyingProcess[]
  occupancyUnknown: boolean
  orchestrationHold: boolean
  gitStatusUnknown: boolean
  defaultAction: 'keep-offline'
  canMarkDoneRecycle: boolean
  canCommitAndPush: boolean
  blockedReasons: string[]
  snapshotDigest: string
}

export type PrepareEjectPreviewResult = {
  mode: 'preview'
  planId: string
  token: string
  expiresAt: number
  mountEpoch: number
  volume: PrepareEjectVolumeInfo
  pools: PrepareEjectPoolSummary[]
  workspaces: PrepareEjectWorkspacePreview[]
  warnings: string[]
  callerCwdOnTargetVolume: boolean
}

export type PrepareEjectActionSelection = {
  worktreeId: string
  action: PrepareEjectAction
  commitMessage?: string
  approvedRuleHash?: string
  expectedRuleHash?: string
  retryPushOnly?: boolean
  confirmUnsavedBuffers?: boolean
}

export type PrepareEjectApplyRequest = {
  mode: 'apply'
  repoId: string
  planId: string
  token: string
  callerCwd?: string
  selections: PrepareEjectActionSelection[]
  confirmedUnsavedBuffers?: boolean
}

export type PrepareEjectWorkspaceOutcome = {
  worktreeId: string
  action: PrepareEjectAction
  status:
    | 'kept-offline'
    | 'recycled'
    | 'committed-and-pushed'
    | 'committed-push-failed'
    | 'blocked'
    | 'failed'
  commitOid?: string
  pushError?: string
  retryPushOnly?: boolean
  reason?: string
}

export type PrepareEjectApplyResult = {
  mode: 'apply'
  planId: string
  volumeUnmounted: boolean
  safeToUnplugWholeDisk: boolean
  otherMountedVolumesOnSameDisk: string[]
  outcomes: PrepareEjectWorkspaceOutcome[]
  busyProcesses: PrepareEjectOccupyingProcess[]
  occupancyUnknown: boolean
  blockers: string[]
  restoredSubscriptions: boolean
}

export type PrepareEjectCancelRequest = {
  mode: 'cancel'
  repoId: string
  planId: string
}

export type PrepareEjectCancelResult = {
  mode: 'cancel'
  planId: string
  cancelled: boolean
  restoredSubscriptions: boolean
}

export type PrepareEjectPreviewRequest = {
  mode: 'preview'
  repoId: string
  callerCwd?: string
}

export type PrepareEjectRequest =
  | PrepareEjectPreviewRequest
  | PrepareEjectApplyRequest
  | PrepareEjectCancelRequest

export type PrepareEjectResult =
  | PrepareEjectPreviewResult
  | PrepareEjectApplyResult
  | PrepareEjectCancelResult

export type BindExternalPoolRequest = {
  repoId: string
  poolId?: string
  mountPath: string
  rootPath: string
  idleLimit?: number
  cleanupOrder?: 'oldest' | 'newest'
}

export type BindExternalPoolResult = {
  repoId: string
  poolId: string
  volumeUuid: string
  mountPath: string
  rootPath: string
  idleLimit: number
  cleanupOrder?: 'oldest' | 'newest'
  state: 'online'
}
