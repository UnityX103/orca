import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND } from '../../../../../../shared/worktree/recycle/worktree-recycle-occupancy'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import {
  clearRecycleOccupancyPromptsForTest,
  getPendingRecycleOccupancyPrompt,
  getPendingRecycleOccupancyQueueLength,
  recycleOccupancyDedupeKey
} from './worktree-recycle-occupancy-dialog-store'

const sleepMock = vi.fn(
  (..._args: unknown[]): Promise<{ failedWorktreeIds: string[]; errors: string[] }> =>
    Promise.resolve({ failedWorktreeIds: [], errors: [] })
)
const purgeMock = vi.fn()
const callRuntimeRpcMock = vi.fn()
const toastLoadingMock = vi.fn()
const toastSuccessMock = vi.fn()
const toastErrorMock = vi.fn()
const toastDismissMock = vi.fn()

vi.mock('sonner', () => ({
  toast: {
    loading: (...args: unknown[]) => toastLoadingMock(...args),
    success: (...args: unknown[]) => toastSuccessMock(...args),
    error: (...args: unknown[]) => toastErrorMock(...args),
    dismiss: (...args: unknown[]) => toastDismissMock(...args)
  }
}))

vi.mock('@/components/sidebar/workspace-actions/sleep/sleep-worktree-flow', () => ({
  sleepWorktreesReportingFailures: (...args: unknown[]) => sleepMock(...args)
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      getKnownWorktreeById: () => ({ instanceId: 'inst-1' }),
      purgeWorktreeTerminalState: purgeMock
    })
  }
}))

import {
  cancelOccupiedWorkspaceRecycle,
  retryOccupiedWorkspaceRecycle,
  startBackgroundWorkspaceRecycle
} from './project-worktree-recycle-actions'

const ruleHash = 'a'.repeat(64)
const token1 = '1'.repeat(64)
const token2 = '2'.repeat(64)

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

describe('worktree recycle occupancy dialog flow & store invariants', () => {
  const recycleLocalMock = vi.fn()
  const approveRuleLocalMock = vi.fn(async () => {})

  beforeEach(() => {
    clearRecycleOccupancyPromptsForTest()
    vi.clearAllMocks()
    vi.stubGlobal('window', {
      api: {
        worktrees: {
          recycle: recycleLocalMock,
          approveRecycleRule: approveRuleLocalMock
        }
      }
    })
  })

  it('dedupes by host+worktree+instance, skips sleep/approve on retry, discards consumed token, avoids purge on refusal, and settles once', async () => {
    const onSettled = vi.fn()
    recycleLocalMock.mockResolvedValueOnce({
      occupancyRefused: {
        kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
        path: '/Users/xpy/orca/workspaces/mida2025/PCXPV3',
        processes: [
          { pid: 51656, name: 'dotnet' },
          { pid: 84580, name: 'node' }
        ],
        canTerminate: true,
        approvalToken: token1
      },
      message: 'A host process still has an open file or working directory.'
    })

    const request = {
      repoId: 'repo-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      target: { worktreeId: 'repo-1::/w/PCXPV3', expectedInstanceId: 'inst-1' },
      rule: { source: 'yaml' as const, script: 'echo {}', hash: ruleHash },
      workspaceLabel: 'PCXPV3',
      onSettled
    } as const

    startBackgroundWorkspaceRecycle(request)
    await flushMicrotasks()

    const dedupeKey = recycleOccupancyDedupeKey(
      LOCAL_EXECUTION_HOST_ID,
      request.target.worktreeId,
      request.target.expectedInstanceId
    )
    expect(getPendingRecycleOccupancyQueueLength()).toBe(1)
    expect(toastDismissMock).toHaveBeenCalled()
    expect(toastErrorMock).not.toHaveBeenCalled()
    expect(purgeMock).not.toHaveBeenCalled()
    expect(onSettled).not.toHaveBeenCalled()
    expect(sleepMock).toHaveBeenCalledTimes(1)
    expect(approveRuleLocalMock).toHaveBeenCalledTimes(1)

    // Re-triggering recycle for the same pending workspace must not duplicate or re-sleep.
    startBackgroundWorkspaceRecycle(request)
    await flushMicrotasks()
    expect(getPendingRecycleOccupancyQueueLength()).toBe(1)
    expect(sleepMock).toHaveBeenCalledTimes(1)

    // Submitting termination that hits EPERM must discard the consumed token and keep dialog open without settling.
    recycleLocalMock.mockRejectedValueOnce(new Error('Could not close dotnet (PID 51656): EPERM'))
    await retryOccupiedWorkspaceRecycle(dedupeKey, 'terminate')
    expect(sleepMock).toHaveBeenCalledTimes(1)
    expect(approveRuleLocalMock).toHaveBeenCalledTimes(1)
    expect(purgeMock).not.toHaveBeenCalled()
    expect(onSettled).not.toHaveBeenCalled()

    const afterError = getPendingRecycleOccupancyPrompt(dedupeKey)
    expect(afterError?.error).toContain('EPERM')
    expect(afterError?.occupancy.approvalToken).toBeUndefined()
    expect(afterError?.occupancy.canTerminate).toBe(false)

    // Plain retry gets a fresh refusal with token2 -> updates prompt cleanly.
    recycleLocalMock.mockResolvedValueOnce({
      occupancyRefused: {
        kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
        path: '/Users/xpy/orca/workspaces/mida2025/PCXPV3',
        processes: [{ pid: 84580, name: 'node' }],
        canTerminate: true,
        approvalToken: token2
      },
      message: 'A host process still has an open file or working directory.'
    })
    await retryOccupiedWorkspaceRecycle(dedupeKey, 'retry')
    expect(getPendingRecycleOccupancyPrompt(dedupeKey)?.occupancy.approvalToken).toBe(token2)
    expect(getPendingRecycleOccupancyPrompt(dedupeKey)?.error).toBe('')

    // Second terminate succeeds -> purges once, removes dialog, settles once.
    recycleLocalMock.mockResolvedValueOnce({
      worktreeId: request.target.worktreeId,
      clean: ['Temp'],
      pool: { enabled: true, limit: 2, excess: 0, directories: [], suggested: [] }
    })
    await retryOccupiedWorkspaceRecycle(dedupeKey, 'terminate')
    expect(sleepMock).toHaveBeenCalledTimes(1)
    expect(approveRuleLocalMock).toHaveBeenCalledTimes(1)
    expect(purgeMock).toHaveBeenCalledTimes(1)
    expect(getPendingRecycleOccupancyQueueLength()).toBe(0)
    expect(onSettled).toHaveBeenCalledTimes(1)
  })

  it('decodes remote RPC RuntimeRpcCallError occupancy data, queues concurrent prompts, and settles once on cancel', async () => {
    const onSettled = vi.fn()
    callRuntimeRpcMock.mockRejectedValueOnce(
      new RuntimeRpcCallError({
        id: 'rpc-1',
        ok: false,
        error: {
          code: 'runtime_error',
          message:
            'A host process still has an open file or working directory in /remote/wt: node (PID 99).',
          data: {
            kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
            path: '/remote/wt',
            processes: [{ pid: 99, name: 'node' }],
            canTerminate: true,
            approvalToken: token1
          }
        }
      })
    )

    startBackgroundWorkspaceRecycle({
      repoId: 'repo-remote',
      hostId: 'runtime:env-1',
      environmentId: 'env-1',
      target: { worktreeId: 'repo-remote::/remote/wt', expectedInstanceId: 'inst-r1' },
      rule: { source: 'paths', paths: { keep: ['cache'], clean: [] }, hash: ruleHash },
      workspaceLabel: 'remote-wt',
      onSettled
    })
    await flushMicrotasks()

    const dedupeKey = recycleOccupancyDedupeKey(
      'runtime:env-1',
      'repo-remote::/remote/wt',
      'inst-r1'
    )
    expect(getPendingRecycleOccupancyPrompt(dedupeKey)?.occupancy.processes).toEqual([
      { pid: 99, name: 'node' }
    ])
    expect(purgeMock).not.toHaveBeenCalled()
    expect(onSettled).not.toHaveBeenCalled()

    cancelOccupiedWorkspaceRecycle(dedupeKey)
    expect(getPendingRecycleOccupancyQueueLength()).toBe(0)
    expect(onSettled).toHaveBeenCalledTimes(1)
  })
})
