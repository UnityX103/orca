import {
  ALL_EXECUTION_HOSTS_SCOPE,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { isRecordRow, nonEmptyText, type ExcludedStoreIndex } from './device-remote-host-index'
import {
  isExcludedWorkspaceSync,
  type SyncHostExclusionCheck
} from './device-remote-host-sidebar-filter'

type Row = Record<string, unknown>

function projectSettingsObject(settings: Row, isExcludedHost: SyncHostExclusionCheck): Row {
  const next: Row = { ...settings }
  if (isRecordRow(settings.hostSettingOverrides)) {
    next.hostSettingOverrides = Object.fromEntries(
      Object.entries(settings.hostSettingOverrides).filter(([hostId]) => !isExcludedHost(hostId))
    )
  }
  const activeEnv = nonEmptyText(settings.activeRuntimeEnvironmentId)
  if (activeEnv && isExcludedHost(`runtime:${encodeURIComponent(activeEnv)}`)) {
    next.activeRuntimeEnvironmentId = null
  }
  if (
    typeof settings.defaultWorktreeHostId === 'string' &&
    isExcludedHost(settings.defaultWorktreeHostId)
  ) {
    next.defaultWorktreeHostId = LOCAL_EXECUTION_HOST_ID
  }
  // Never project an excluded trackerAccountHost to 'local' or undefined: null keeps mobile unconfirmed.
  if (
    typeof settings.trackerAccountHost === 'string' &&
    isExcludedHost(settings.trackerAccountHost)
  ) {
    next.trackerAccountHost = null
  }
  return next
}

export function projectSettingsForExcludedRemoteHosts(
  result: unknown,
  isExcludedHost: SyncHostExclusionCheck
): unknown {
  if (!isRecordRow(result)) {
    return result
  }
  if (isRecordRow(result.settings)) {
    return { ...result, settings: projectSettingsObject(result.settings, isExcludedHost) }
  }
  return projectSettingsObject(result, isExcludedHost)
}

export function projectUiObjectForExcludedRemoteHosts(
  ui: Row,
  index: ExcludedStoreIndex,
  isExcludedHost: SyncHostExclusionCheck
): Row {
  const next: Row = { ...ui }
  if (typeof ui.workspaceHostScope === 'string' && isExcludedHost(ui.workspaceHostScope)) {
    next.workspaceHostScope = ALL_EXECUTION_HOSTS_SCOPE
  }
  if (Array.isArray(ui.visibleWorkspaceHostIds)) {
    const filtered = ui.visibleWorkspaceHostIds.filter(
      (id) => typeof id === 'string' && !isExcludedHost(id)
    )
    next.visibleWorkspaceHostIds =
      ui.visibleWorkspaceHostIds.length > 0 && filtered.length === 0 ? null : filtered
  }
  if (Array.isArray(ui.workspaceHostOrder)) {
    next.workspaceHostOrder = ui.workspaceHostOrder.filter(
      (id) => typeof id === 'string' && !isExcludedHost(id)
    )
  }
  if (Array.isArray(ui.manualRepoOrder)) {
    next.manualRepoOrder = ui.manualRepoOrder.filter((entry) => {
      if (typeof entry === 'string') {
        return !index.excludedRepoIds.has(entry)
      }
      return (
        isRecordRow(entry) &&
        !isExcludedHost(nonEmptyText(entry.hostId)) &&
        !index.excludedRepoIds.has(nonEmptyText(entry.repoId) ?? '')
      )
    })
  }
  if (Array.isArray(ui.filterRepoIds)) {
    next.filterRepoIds = ui.filterRepoIds.filter(
      (id) => typeof id === 'string' && !index.excludedRepoIds.has(id)
    )
  }
  if (isRecordRow(ui.notificationsMutedByWorktree)) {
    next.notificationsMutedByWorktree = Object.fromEntries(
      Object.entries(ui.notificationsMutedByWorktree).filter(
        ([worktreeId]) => !isExcludedWorkspaceSync(worktreeId, index, isExcludedHost)
      )
    )
  }
  return next
}

export function projectUiStateForExcludedRemoteHosts(
  result: unknown,
  index: ExcludedStoreIndex,
  isExcludedHost: SyncHostExclusionCheck
): unknown {
  if (!isRecordRow(result)) {
    return result
  }
  if (isRecordRow(result.ui)) {
    return {
      ...result,
      ui: projectUiObjectForExcludedRemoteHosts(result.ui, index, isExcludedHost)
    }
  }
  return projectUiObjectForExcludedRemoteHosts(result, index, isExcludedHost)
}
