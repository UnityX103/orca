import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store'
import type { WorktreeApi } from '../../../../../../preload/api/workspaces/worktree-api'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { hostWorktreeTarget } from '../../../../../../shared/worktree/host-qualified-identity'
import type {
  WorktreePoolSelection,
  WorktreeRecycleSettings
} from '../../../../../../shared/worktree/recycle/worktree-recycle-types'

type RecycleActions = {
  readAvailability: () => ReturnType<WorktreeApi['recycleAvailability']>
  readPool: (estimate?: WorktreePoolSelection[]) => ReturnType<WorktreeApi['recyclePool']>
  readRule: () => ReturnType<WorktreeApi['recycleRule']>
  approveRule: (hash: string) => ReturnType<WorktreeApi['approveRecycleRule']>
  reconcile: (selection: WorktreePoolSelection) => ReturnType<WorktreeApi['reconcileRecyclePool']>
  recycle: WorktreeApi['recycle']
  evict: WorktreeApi['evictRecyclePool']
}

export function purgeRecycledWorkspaceState(
  hostId: ExecutionHostId,
  target: { worktreeId: string; expectedInstanceId: string }
): void {
  const state = useAppStore.getState()
  if (
    state.getKnownWorktreeById(target.worktreeId, hostId)?.instanceId === target.expectedInstanceId
  ) {
    state.purgeWorktreeTerminalState([hostWorktreeTarget({ id: target.worktreeId, hostId })])
  }
}

export async function saveProjectWorktreeRecycleSettings(
  repoId: string,
  settings: WorktreeRecycleSettings
): Promise<void> {
  await window.api.worktrees.recycleSettings(repoId, settings)
  const { fetchRepos, awaitLocalRepoCatalogSettlement } = useAppStore.getState()
  await fetchRepos({ runtimeEnvironmentId: null })
  await awaitLocalRepoCatalogSettlement()
}

export function projectWorktreeRecycleActions(
  repoId: string,
  environmentId?: string
): RecycleActions {
  const local = window.api.worktrees
  if (!environmentId) {
    return {
      readAvailability: () => local.recycleAvailability(repoId),
      readPool: (estimate) => local.recyclePool(repoId, estimate),
      readRule: () => local.recycleRule(repoId),
      approveRule: (hash) => local.approveRecycleRule(repoId, hash),
      reconcile: (selection) => local.reconcileRecyclePool(repoId, selection),
      recycle: (request) => local.recycle(request),
      evict: (request) => local.evictRecyclePool(request)
    }
  }
  const target = { kind: 'environment' as const, environmentId }
  return {
    readAvailability: () => callRuntimeRpc(target, 'worktree.recycleAvailability', { repoId }),
    readPool: (estimate) => callRuntimeRpc(target, 'worktree.recyclePool', { repoId, estimate }),
    readRule: () => callRuntimeRpc(target, 'worktree.recycleRule', { repoId }),
    approveRule: (hash) => callRuntimeRpc(target, 'worktree.approveRecycleRule', { repoId, hash }),
    reconcile: (selection) =>
      callRuntimeRpc(target, 'worktree.reconcileRecyclePool', { repoId, selection }),
    recycle: (request) =>
      callRuntimeRpc(target, 'worktree.recycle', request, { timeoutMs: 240_000 }),
    evict: (request) =>
      callRuntimeRpc(target, 'worktree.evictRecyclePool', request, { timeoutMs: 240_000 })
  }
}
