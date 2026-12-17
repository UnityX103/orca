import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  isWorktreeRecycleHostOccupancyReply,
  readWorktreeRecycleHostOccupancy,
  WorktreeRecycleHostOccupancyError,
  type WorktreeRecycleTerminateOccupancyApproval
} from '../../../../../../shared/worktree/recycle/worktree-recycle-occupancy'
import type { WorktreeRecycleResult } from '../../../../../../shared/worktree/recycle/worktree-recycle-types'
import type { WorktreeApi } from '../../../../../../preload/api/workspaces/worktree-api'
import {
  getPendingRecycleOccupancyPrompt,
  removeRecycleOccupancyPrompt,
  updateRecycleOccupancyPrompt
} from './worktree-recycle-occupancy-dialog-store'

function decodeRecycleReply(
  reply: Awaited<ReturnType<WorktreeApi['recycle']>>
): WorktreeRecycleResult {
  if (!isWorktreeRecycleHostOccupancyReply(reply)) {
    return reply
  }
  const occupancy = readWorktreeRecycleHostOccupancy(reply.occupancyRefused)
  if (occupancy && typeof reply.message === 'string') {
    throw new WorktreeRecycleHostOccupancyError(reply.message, occupancy)
  }
  throw new Error(typeof reply.message === 'string' ? reply.message : 'Failed to recycle workspace')
}

export async function invokeRecycleWorktreeCall(args: {
  recycle: WorktreeApi['recycle']
  hostId: ExecutionHostId
  target: { worktreeId: string; expectedInstanceId: string }
  approvedRuleHash?: string
  expectedRuleHash: string
  terminateOccupancyApproval?: WorktreeRecycleTerminateOccupancyApproval
  purgeState: (
    hostId: ExecutionHostId,
    target: { worktreeId: string; expectedInstanceId: string }
  ) => void
}): Promise<WorktreeRecycleResult> {
  const {
    recycle,
    hostId,
    target,
    approvedRuleHash,
    expectedRuleHash,
    terminateOccupancyApproval,
    purgeState
  } = args
  let reply: Awaited<ReturnType<WorktreeApi['recycle']>>
  try {
    reply = await recycle({
      ...target,
      ...(approvedRuleHash ? { approvedRuleHash } : {}),
      expectedRuleHash,
      ...(terminateOccupancyApproval ? { terminateOccupancyApproval } : {})
    })
  } catch (error) {
    if (error instanceof RuntimeRpcCallError) {
      const occupancy = readWorktreeRecycleHostOccupancy(error.response.error.data)
      if (occupancy) {
        throw new WorktreeRecycleHostOccupancyError(error.message, occupancy, { cause: error })
      }
    }
    throw error
  }
  const result = decodeRecycleReply(reply)
  // Only purge client workspace state after the host confirms recycling succeeded.
  purgeState(hostId, target)
  return result
}

export async function runOccupiedWorkspaceRecycleRetry(args: {
  dedupeKey: string
  mode: 'terminate' | 'retry'
  acquireLock: (worktreeId: string) => boolean
  releaseLock: (worktreeId: string) => void
  invokeRecycle: (params: {
    repoId: string
    hostId: ExecutionHostId
    environmentId?: string
    target: { worktreeId: string; expectedInstanceId: string }
    approvedRuleHash?: string
    expectedRuleHash: string
    terminateOccupancyApproval?: WorktreeRecycleTerminateOccupancyApproval
  }) => Promise<WorktreeRecycleResult>
}): Promise<void> {
  const { dedupeKey, mode, acquireLock, releaseLock, invokeRecycle } = args
  const prompt = getPendingRecycleOccupancyPrompt(dedupeKey)
  if (!prompt || prompt.busyAction !== null) {
    return
  }
  let terminateOccupancyApproval: WorktreeRecycleTerminateOccupancyApproval | undefined
  if (mode === 'terminate') {
    const token = prompt.occupancy.approvalToken
    if (!prompt.occupancy.canTerminate || !token || prompt.occupancy.processes.length === 0) {
      return
    }
    terminateOccupancyApproval = {
      token,
      processes: prompt.occupancy.processes.map(({ pid, name }) => ({ pid, name }))
    }
  }
  if (!acquireLock(prompt.target.worktreeId)) {
    return
  }
  updateRecycleOccupancyPrompt(dedupeKey, (current) => ({
    ...current,
    busyAction: mode,
    error: '',
    // Discard the one-time token on submit; only a fresh refusal can re-authorize termination.
    occupancy:
      mode === 'terminate'
        ? {
            kind: current.occupancy.kind,
            path: current.occupancy.path,
            processes: current.occupancy.processes,
            canTerminate: false
          }
        : current.occupancy
  }))
  const toastId = `worktree-recycle:${prompt.target.worktreeId}`
  try {
    // Dialog retries invoke recycle directly without re-running auto-sleep or YAML rule approval.
    await invokeRecycle({
      repoId: prompt.repoId,
      hostId: prompt.hostId,
      environmentId: prompt.environmentId,
      target: prompt.target,
      approvedRuleHash: prompt.approvedRuleHash,
      expectedRuleHash: prompt.expectedRuleHash,
      terminateOccupancyApproval
    })
    const settledPrompt = removeRecycleOccupancyPrompt(dedupeKey)
    toast.success(
      translate(
        'components.settings.repository.recycle.recycledToast',
        'Workspace recycled in place for reuse'
      ),
      { id: toastId }
    )
    settledPrompt?.settleOnce()
  } catch (failure: unknown) {
    if (failure instanceof WorktreeRecycleHostOccupancyError) {
      updateRecycleOccupancyPrompt(dedupeKey, (current) => ({
        ...current,
        busyAction: null,
        error: '',
        occupancy: failure.data
      }))
      return
    }
    updateRecycleOccupancyPrompt(dedupeKey, (current) => ({
      ...current,
      busyAction: null,
      error: failure instanceof Error ? failure.message : String(failure)
    }))
  } finally {
    releaseLock(prompt.target.worktreeId)
  }
}

export function cancelOccupiedWorkspaceRecyclePrompt(dedupeKey: string): void {
  const prompt = getPendingRecycleOccupancyPrompt(dedupeKey)
  if (!prompt || prompt.busyAction !== null) {
    return
  }
  const removed = removeRecycleOccupancyPrompt(dedupeKey)
  removed?.settleOnce()
}
