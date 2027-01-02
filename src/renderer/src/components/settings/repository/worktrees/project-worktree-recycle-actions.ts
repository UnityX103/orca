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
import {
  WorktreeRecycleHostOccupancyError,
  type WorktreeRecycleTerminateOccupancyApproval
} from '../../../../../../shared/worktree/recycle/worktree-recycle-occupancy'
import type {
  WorktreePoolSelection,
  WorktreeRecycleResult,
  WorktreeRecycleRuleSource,
  WorktreeRecycleSettings
} from '../../../../../../shared/worktree/recycle/worktree-recycle-types'
import {
  enqueueRecycleOccupancyPrompt,
  hasPendingRecycleOccupancyPrompt,
  recycleOccupancyDedupeKey
} from './worktree-recycle-occupancy-dialog-store'
import {
  cancelOccupiedWorkspaceRecyclePrompt,
  invokeRecycleWorktreeCall,
  runOccupiedWorkspaceRecycleRetry
} from './worktree-recycle-occupancy-retry'

const recyclingWorktreeIds = new Set<string>()
const recyclingListeners = new Set<() => void>()

function emitRecyclingChange(): void {
  for (const listener of recyclingListeners) {
    listener()
  }
}

function acquireWorktreeRecycleLock(worktreeId: string): boolean {
  if (recyclingWorktreeIds.has(worktreeId)) {
    return false
  }
  recyclingWorktreeIds.add(worktreeId)
  emitRecyclingChange()
  return true
}

function releaseWorktreeRecycleLock(worktreeId: string): void {
  recyclingWorktreeIds.delete(worktreeId)
  emitRecyclingChange()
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
  bindExternalPool: WorktreeApi['bindExternalPool']
  prepareEject: WorktreeApi['prepareEject']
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

export function invokeRecycleWorktree(args: {
  repoId: string
  hostId: ExecutionHostId
  environmentId?: string
  target: { worktreeId: string; expectedInstanceId: string }
  approvedRuleHash?: string
  expectedRuleHash: string
  terminateOccupancyApproval?: WorktreeRecycleTerminateOccupancyApproval
}): Promise<WorktreeRecycleResult> {
  const actions = projectWorktreeRecycleActions(args.repoId, args.environmentId)
  return invokeRecycleWorktreeCall({
    recycle: actions.recycle,
    hostId: args.hostId,
    target: args.target,
    approvedRuleHash: args.approvedRuleHash,
    expectedRuleHash: args.expectedRuleHash,
    terminateOccupancyApproval: args.terminateOccupancyApproval,
    purgeState: purgeRecycledWorkspaceState
  })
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
  // Auto-sleep stops active terminals and native chat sessions only on the initial recycle attempt.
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
  await invokeRecycleWorktree({
    repoId,
    hostId,
    environmentId,
    target,
    approvedRuleHash,
    expectedRuleHash: rule.hash
  })
}

export function retryOccupiedWorkspaceRecycle(
  dedupeKey: string,
  mode: 'terminate' | 'retry'
): Promise<void> {
  return runOccupiedWorkspaceRecycleRetry({
    dedupeKey,
    mode,
    acquireLock: acquireWorktreeRecycleLock,
    releaseLock: releaseWorktreeRecycleLock,
    invokeRecycle: invokeRecycleWorktree
  })
}

export function cancelOccupiedWorkspaceRecycle(dedupeKey: string): void {
  cancelOccupiedWorkspaceRecyclePrompt(dedupeKey)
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
  const { repoId, hostId, environmentId, target, rule, workspaceLabel, onSettled } = args
  const dedupeKey = recycleOccupancyDedupeKey(hostId, target.worktreeId, target.expectedInstanceId)
  if (
    hasPendingRecycleOccupancyPrompt(dedupeKey) ||
    !acquireWorktreeRecycleLock(target.worktreeId)
  ) {
    return
  }
  let settled = false
  const settleOnce = () => {
    if (settled) {
      return
    }
    settled = true
    onSettled?.()
  }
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
  let deferredToDialog = false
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
      if (failure instanceof WorktreeRecycleHostOccupancyError) {
        deferredToDialog = true
        toast.dismiss(toastId)
        enqueueRecycleOccupancyPrompt({
          repoId,
          hostId,
          environmentId,
          target,
          approvedRuleHash: rule.source === 'yaml' ? rule.hash : undefined,
          expectedRuleHash: rule.hash,
          workspaceLabel,
          occupancy: failure.data,
          settleOnce
        })
        return
      }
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
      releaseWorktreeRecycleLock(target.worktreeId)
      if (!deferredToDialog) {
        settleOnce()
      }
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
      evict: (request) => local.evictRecyclePool(request),
      bindExternalPool: (request) => local.bindExternalPool(request),
      prepareEject: (request) => local.prepareEject(request)
    }
  }
  const target = { kind: 'environment' as const, environmentId }
  return {
    readAvailability: () =>
      callRuntimeRpc<Awaited<ReturnType<RecycleActions['readAvailability']>>>(
        target,
        'worktree.recycleAvailability',
        { repoId }
      ),
    readPool: (estimate) =>
      callRuntimeRpc<Awaited<ReturnType<RecycleActions['readPool']>>>(
        target,
        'worktree.recyclePool',
        { repoId, estimate }
      ),
    readRule: () =>
      callRuntimeRpc<Awaited<ReturnType<RecycleActions['readRule']>>>(
        target,
        'worktree.recycleRule',
        { repoId }
      ),
    approveRule: (hash) =>
      callRuntimeRpc<Awaited<ReturnType<RecycleActions['approveRule']>>>(
        target,
        'worktree.approveRecycleRule',
        { repoId, hash }
      ),
    reconcile: (selection) =>
      callRuntimeRpc<Awaited<ReturnType<RecycleActions['reconcile']>>>(
        target,
        'worktree.reconcileRecyclePool',
        { repoId, selection }
      ),
    recycle: (request) =>
      callRuntimeRpc<Awaited<ReturnType<RecycleActions['recycle']>>>(
        target,
        'worktree.recycle',
        request,
        { timeoutMs: 240_000 }
      ),
    evict: (request) =>
      callRuntimeRpc<Awaited<ReturnType<RecycleActions['evict']>>>(
        target,
        'worktree.evictRecyclePool',
        request,
        { timeoutMs: 240_000 }
      ),
    bindExternalPool: () =>
      Promise.reject(new Error('External APFS pool binding is only supported on the local host.')),
    prepareEject: () =>
      Promise.reject(new Error('Prepare-eject is only supported on the local execution host.'))
  }
}
