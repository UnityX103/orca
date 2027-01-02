import {
  WorktreeRecycle,
  WorktreeRecyclePool,
  WorktreeRecyclePoolStatus,
  WorktreeRecycleEviction,
  WorktreeRecycleApproval,
  WorktreeRecycleRecovery,
  WorktreePrepareEject
} from '../../../../../shared/rpc-contract/workspaces/worktree-recycle-params'
import { sanitizeWorkspacePreviewForRpc } from '../../../workspaces/recycle/runtime-prepare-eject-helpers'
import { defineMethod, type RpcContext } from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'
import { resolvePairedCallerHostId } from '../pairing/paired-caller-host-id'

function isPairedDesktopPerson(context: RpcContext): boolean {
  return (
    context.callerScope?.kind === 'runtime-paired' &&
    !context.callerScope.browser &&
    context.caller?.kind === 'paired-device' &&
    context.clientKind !== 'mobile' &&
    context.orchestrationCaller === undefined &&
    isPersonCaller(context) &&
    !context.plugin
  )
}

function requireRecycleTerminationPerson(context: RpcContext): void {
  if (
    context.plugin ||
    context.orchestrationCaller !== undefined ||
    context.clientKind === 'mobile' ||
    context.callerScope?.kind === 'mobile'
  ) {
    throw Object.assign(
      new Error('Only a desktop user can approve closing host processes during recycling.'),
      { code: 'forbidden' }
    )
  }
  if (isPairedDesktopPerson(context)) {
    return
  }
  if (
    context.caller?.kind === 'desktop' &&
    (!context.callerScope || context.callerScope.kind === 'owner')
  ) {
    return
  }
  throw Object.assign(
    new Error('Only a desktop user can approve closing host processes during recycling.'),
    { code: 'forbidden' }
  )
}

function requireRecycleOwner(context: RpcContext): void {
  if (isPairedDesktopPerson(context)) {
    return
  }
  if (
    context.caller?.kind === 'paired-device' ||
    (context.callerScope && context.callerScope.kind !== 'owner')
  ) {
    throw Object.assign(new Error('Manage workspace recycling on the execution host.'), {
      code: 'forbidden'
    })
  }
}

function requireLocalOwnerForPrepareEject(
  context: RpcContext,
  mode: 'preview' | 'apply' | 'cancel'
): void {
  const isBlockedCaller =
    Boolean(context.plugin) ||
    context.orchestrationCaller !== undefined ||
    context.clientKind === 'mobile' ||
    context.caller?.kind === 'paired-device' ||
    (context.callerScope !== undefined && context.callerScope.kind !== 'owner')
  if (isBlockedCaller) {
    throw Object.assign(
      new Error('Prepare-eject is restricted to the local execution host owner.'),
      { code: 'forbidden' }
    )
  }
  if (
    mode === 'apply' &&
    context.caller &&
    context.caller.kind !== 'desktop' &&
    context.caller.kind !== 'local-cli'
  ) {
    throw Object.assign(
      new Error('Applying prepare-eject requires a local desktop or CLI owner session.'),
      { code: 'forbidden' }
    )
  }
}

export const WORKTREE_RECYCLE_METHODS = [
  defineMethod({
    name: 'worktree.recycle',
    callers: { phone: 'refused', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreeRecycle,
    handler: (params, context) => {
      if (params.terminateOccupancyApproval !== undefined) {
        requireRecycleTerminationPerson(context)
      } else {
        requireRecycleOwner(context)
      }
      const { runtime } = context
      return runtime.recycleManagedWorktree({
        ...params,
        hostId: resolvePairedCallerHostId(
          () => runtime.parts.catalog.listRepos(),
          params.worktreeId,
          params.hostId
        )
      })
    }
  }),
  defineMethod({
    name: 'worktree.recycleAvailability',
    callers: { phone: 'refused', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreeRecyclePool,
    handler: (params, { runtime }) => runtime.getWorktreeRecycleAvailability(params.repoId)
  }),
  defineMethod({
    name: 'worktree.recyclePool',
    callers: { phone: 'refused', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreeRecyclePoolStatus,
    handler: (params, context) => {
      if (params.estimate?.length) {
        requireRecycleOwner(context)
      }
      return context.runtime.getWorktreeRecyclePool(params.repoId, params.estimate)
    }
  }),
  defineMethod({
    name: 'worktree.recycleRule',
    callers: { phone: 'refused', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreeRecyclePool,
    handler: async (params, { runtime }) => {
      const rule = await runtime.getWorktreeRecycleRule(params.repoId)
      return rule?.source === 'local' ? { ...rule, script: '' } : rule
    }
  }),
  defineMethod({
    name: 'worktree.approveRecycleRule',
    callers: { phone: 'refused', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreeRecycleApproval,
    handler: (params, context) => {
      requireRecycleOwner(context)
      return context.runtime.approveWorktreeRecycleRule(params.repoId, params.hash)
    }
  }),
  defineMethod({
    name: 'worktree.evictRecyclePool',
    callers: { phone: 'refused', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreeRecycleEviction,
    handler: (params, context) => {
      requireRecycleOwner(context)
      return context.runtime.evictWorktreeRecyclePool(params)
    }
  }),
  defineMethod({
    name: 'worktree.reconcileRecyclePool',
    callers: { phone: 'refused', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreeRecycleRecovery,
    handler: (params, context) => {
      requireRecycleOwner(context)
      return context.runtime.reconcileWorktreeRecyclePool(params.repoId, params.selection)
    }
  }),
  defineMethod({
    name: 'worktree.prepareEject',
    callers: { phone: 'refused', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreePrepareEject,
    handler: async (params, context) => {
      requireLocalOwnerForPrepareEject(context, params.mode)
      const result = await context.runtime.prepareEjectExternalPool(params, 'local-owner')
      if (result.mode === 'preview') {
        return {
          ...result,
          workspaces: result.workspaces.map(sanitizeWorkspacePreviewForRpc)
        }
      }
      return result
    }
  })
]
