import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { sleepWorktreesReportingFailures } from '@/components/sidebar/workspace-actions/sleep/sleep-worktree-flow'
import type { WorktreeApi } from '../../../../../../preload/api/workspaces/worktree-api'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { hostWorktreeTarget } from '../../../../../../shared/worktree/host-qualified-identity'
import type {
  WorktreePoolSelection,
  WorktreeRecycleRuleSource,
  WorktreeRecycleSettings
} from '../../../../../../shared/worktree/recycle/worktree-recycle-types'

const recyclingWorktreeIds = new Set<string>()
const recyclingListeners = new Set<() => void>()

function emitRecyclingChange(): void {
  for (const listener of recyclingListeners) {
    listener()
  }
}

export function isWorktreeRecycling(worktreeId: string): boolean {
  return recyclingWorktreeIds.has(worktreeId)
}

export function subscribeWorktreeRecycling(listener: () => void): () => void {
  recyclingListeners.add(listener)
  return () => {
    recyclingListeners.delete(listener)
  }
}

export function useIsWorktreeRecycling(worktreeId: string | undefined): boolean {
  return useSyncExternalStore(
    subscribeWorktreeRecycling,
    () => (worktreeId ? isWorktreeRecycling(worktreeId) : false),
    () => false
  )
}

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

export async function recycleWorkspaceWithAutoSleep(args: {
  repoId: string
  hostId: ExecutionHostId
  environmentId?: string
  target: { worktreeId: string; expectedInstanceId: string }
  rule: WorktreeRecycleRuleSource
}): Promise<void> {
  const { repoId, hostId, environmentId, target, rule } = args
  const actions = projectWorktreeRecycleActions(repoId, environmentId)
  // Auto-sleep stops active terminals and native chat sessions so users don't have to sleep manually first.
  const sleepOutcome = await sleepWorktreesReportingFailures([target.worktreeId], {
    markChatsAsleep: true
  })
  if (sleepOutcome.failedWorktreeIds.length > 0) {
    throw new Error(
      sleepOutcome.errors.join('\n') || 'Failed to stop running sessions before recycling.'
    )
  }
  const approvedRuleHash = rule.source === 'yaml' ? rule.hash : undefined
  if (approvedRuleHash) {
    await actions.approveRule(approvedRuleHash)
  }
  await actions.recycle({ ...target, approvedRuleHash, expectedRuleHash: rule.hash })
  purgeRecycledWorkspaceState(hostId, target)
}

/** Run recycling in the background with toast progress so dialogs never block the UI. */
export function startBackgroundWorkspaceRecycle(args: {
  repoId: string
  hostId: ExecutionHostId
  environmentId?: string
  target: { worktreeId: string; expectedInstanceId: string }
  rule: WorktreeRecycleRuleSource
  workspaceLabel?: string
  onSettled?: () => void
}): void {
  const { target, workspaceLabel, onSettled } = args
  if (recyclingWorktreeIds.has(target.worktreeId)) {
    return
  }
  recyclingWorktreeIds.add(target.worktreeId)
  emitRecyclingChange()
  const toastId = `worktree-recycle:${target.worktreeId}`
  toast.loading(
    workspaceLabel
      ? translate(
          'components.settings.repository.recycle.recyclingNamedToast',
          'Recycling "{{name}}" in the background…',
          { name: workspaceLabel }
        )
      : translate(
          'components.settings.repository.recycle.recyclingToast',
          'Recycling workspace in the background…'
        ),
    { id: toastId }
  )
  void recycleWorkspaceWithAutoSleep(args)
    .then(() => {
      toast.success(
        translate(
          'components.settings.repository.recycle.recycledToast',
          'Workspace recycled in place for reuse'
        ),
        { id: toastId }
      )
    })
    .catch((failure: unknown) => {
      toast.error(
        translate(
          'components.settings.repository.recycle.recycleFailedToast',
          'Failed to recycle workspace'
        ),
        {
          id: toastId,
          description: failure instanceof Error ? failure.message : String(failure)
        }
      )
    })
    .finally(() => {
      recyclingWorktreeIds.delete(target.worktreeId)
      emitRecyclingChange()
      onSettled?.()
    })
}

export function openProjectRecycleSettings(
  repoId: string,
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): void {
  const state = useAppStore.getState()
  state.setSettingsSearchQuery('')
  state.openSettingsTarget({
    pane: 'repo',
    repoId,
    hostId,
    sectionId: 'repository-workspace-recycle'
  })
  state.openSettingsPage()
}

export function openCustomExtensionsRecycleSettings(): void {
  const state = useAppStore.getState()
  state.setSettingsSearchQuery('')
  state.openSettingsTarget({
    pane: 'custom-extensions',
    repoId: null,
    sectionId: 'custom-extensions-recycle'
  })
  state.openSettingsPage()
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
