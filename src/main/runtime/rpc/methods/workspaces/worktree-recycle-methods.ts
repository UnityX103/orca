import {
  WorktreeRecycle,
  WorktreeRecyclePool,
  WorktreeRecyclePoolStatus,
  WorktreeRecycleEviction,
  WorktreeRecycleApproval,
  WorktreeRecycleRecovery
} from '../../../../../shared/rpc-contract/workspaces/worktree-recycle-params'
import { defineMethod } from '../../core'
import { resolvePairedCallerHostId } from '../pairing/paired-caller-host-id'

export const WORKTREE_RECYCLE_METHODS = [
  defineMethod({
    name: 'worktree.recycle',
    permission: 'workspace',
    params: WorktreeRecycle,
    handler: (params, { runtime }) =>
      runtime.recycleManagedWorktree({
        ...params,
        hostId: resolvePairedCallerHostId(
          () => runtime.listRepos(),
          params.worktreeId,
          params.hostId
        )
      })
  }),
  defineMethod({
    name: 'worktree.recycleAvailability',
    permission: 'workspace',
    params: WorktreeRecyclePool,
    handler: (params, { runtime }) => runtime.getWorktreeRecycleAvailability(params.repoId)
  }),
  defineMethod({
    name: 'worktree.recyclePool',
    permission: 'workspace',
    params: WorktreeRecyclePoolStatus,
    handler: (params, { runtime }) => runtime.getWorktreeRecyclePool(params.repoId, params.estimate)
  }),
  defineMethod({
    name: 'worktree.recycleRule',
    permission: 'workspace',
    params: WorktreeRecyclePool,
    handler: async (params, { runtime }) => {
      const rule = await runtime.getWorktreeRecycleRule(params.repoId)
      return rule?.source === 'local' ? { source: 'local' as const, script: '' } : rule
    }
  }),
  defineMethod({
    name: 'worktree.approveRecycleRule',
    permission: 'workspace',
    params: WorktreeRecycleApproval,
    handler: (params, { runtime }) => runtime.approveWorktreeRecycleRule(params.repoId, params.hash)
  }),
  defineMethod({
    name: 'worktree.evictRecyclePool',
    permission: 'workspace',
    params: WorktreeRecycleEviction,
    handler: (params, { runtime }) => runtime.evictWorktreeRecyclePool(params)
  }),
  defineMethod({
    name: 'worktree.reconcileRecyclePool',
    permission: 'workspace',
    params: WorktreeRecycleRecovery,
    handler: (params, { runtime }) =>
      runtime.reconcileWorktreeRecyclePool(params.repoId, params.selection)
  })
]
