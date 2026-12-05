import type { WorktreeApi } from '../../../../../preload/api/workspaces/worktree-api'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { invalidateRuntimeWorktreeCaches } from '../../runtime/client/web-runtime-session'

function hostSettingsOnly(): Promise<never> {
  return Promise.reject(
    new Error('Change the recycle settings and approve rules on the execution host.')
  )
}

export const webWorktreeRecycleCalls: Pick<
  WorktreeApi,
  | 'recyclePool'
  | 'recycleSettings'
  | 'recycleRule'
  | 'approveRecycleRule'
  | 'recycle'
  | 'evictRecyclePool'
> = {
  recyclePool: (repoId, estimate) =>
    callRuntimeResult('worktree.recyclePool', { repoId, estimate }),
  recycleRule: (repoId) => callRuntimeResult('worktree.recycleRule', { repoId }),
  recycleSettings: hostSettingsOnly,
  approveRecycleRule: hostSettingsOnly,
  recycle: async (request) => {
    const result = await callRuntimeResult<Awaited<ReturnType<WorktreeApi['recycle']>>>(
      'worktree.recycle',
      request
    )
    invalidateRuntimeWorktreeCaches()
    return result
  },
  evictRecyclePool: (request) => callRuntimeResult('worktree.evictRecyclePool', request)
}
