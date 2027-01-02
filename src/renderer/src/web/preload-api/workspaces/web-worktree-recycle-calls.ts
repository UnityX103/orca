import type { WorktreeApi } from '../../../../../preload/api/workspaces/worktree-api'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { invalidateRuntimeWorktreeCaches } from '../../runtime/client/web-runtime-session'

function hostSettingsOnly(): Promise<never> {
  return Promise.reject(new Error('Change the recycle settings on the execution host.'))
}

export const webWorktreeRecycleCalls: Pick<
  WorktreeApi,
  | 'recycleAvailability'
  | 'recycleHostStatus'
  | 'setRecycleHostEnabled'
  | 'recyclePool'
  | 'recycleSettings'
  | 'recycleRule'
  | 'approveRecycleRule'
  | 'reconcileRecyclePool'
  | 'recycle'
  | 'evictRecyclePool'
  | 'bindExternalPool'
  | 'prepareEject'
> = {
  recycleAvailability: (repoId) => callRuntimeResult('worktree.recycleAvailability', { repoId }),
  recycleHostStatus: hostSettingsOnly,
  setRecycleHostEnabled: hostSettingsOnly,
  recyclePool: (repoId, estimate) =>
    callRuntimeResult('worktree.recyclePool', { repoId, estimate }),
  recycleRule: (repoId) => callRuntimeResult('worktree.recycleRule', { repoId }),
  recycleSettings: hostSettingsOnly,
  approveRecycleRule: (repoId, hash) =>
    callRuntimeResult('worktree.approveRecycleRule', { repoId, hash }),
  reconcileRecyclePool: (repoId, selection) =>
    callRuntimeResult('worktree.reconcileRecyclePool', { repoId, selection }),
  recycle: async (request) => {
    const result = await callRuntimeResult<Awaited<ReturnType<WorktreeApi['recycle']>>>(
      'worktree.recycle',
      request
    )
    invalidateRuntimeWorktreeCaches()
    return result
  },
  evictRecyclePool: (request) => callRuntimeResult('worktree.evictRecyclePool', request),
  bindExternalPool: hostSettingsOnly,
  prepareEject: hostSettingsOnly
}
