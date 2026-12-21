import { isRecordRow, nonEmptyText, type OwnWslHostLookup } from './device-remote-host-index'
import { collectExcludedStoreIndex } from './device-remote-host-store-index'
import type { RemoteHostAdmissionRuntime } from './device-remote-host-admission'
import {
  filterDesktopSidebarFactsForRemoteHosts,
  filterPairedServerRowsForRemoteHosts,
  filterProjectSectionsCatalogForRemoteHosts
} from './device-remote-host-catalog-filter'
import {
  projectSettingsForExcludedRemoteHosts,
  projectUiStateForExcludedRemoteHosts
} from './device-remote-host-settings-projection'
import {
  isExcludedRepoRowSync,
  isExcludedWorkspaceSync,
  isHostQualifiedRepoKeyExcluded,
  type SyncHostExclusionCheck
} from './device-remote-host-sidebar-filter'
import {
  collectAllowedRepoIconIds,
  filterHostScopeMetadata,
  filterRepoIconsReplyArray,
  isExcludedPolicyRow,
  remapDeferredCatalogIcons,
  resolveSyncHostExclusion
} from './device-remote-host-sync-rules'
import {
  filterAutomationListResult,
  filterAutomationRunsResult,
  filterBotGroupsRemoteMembers,
  filterProjectListResult
} from './device-remote-host-automation-policy'

export {
  filterHostScopeMetadata,
  isExcludedAutomationRecord,
  wrapMobileRelayHostsForDevice
} from './device-remote-host-sync-rules'

type Row = Record<string, unknown>

function filterRowsField(
  result: unknown,
  field: string,
  keep: (row: Row) => boolean,
  isExcludedHost?: SyncHostExclusionCheck
): unknown {
  if (!isRecordRow(result) || !Array.isArray(result[field])) {
    return isExcludedHost ? filterHostScopeMetadata(result, isExcludedHost) : result
  }
  const kept: Row[] = []
  const oldToNewIndex = new Map<number, number>()
  result[field].forEach((row, oldIndex) => {
    if (isRecordRow(row) && keep(row)) {
      oldToNewIndex.set(oldIndex, kept.length)
      kept.push(row)
    }
  })
  const next = remapDeferredCatalogIcons(
    {
      ...result,
      [field]: kept,
      ...('totalCount' in result ? { totalCount: kept.length } : {})
    },
    oldToNewIndex
  )
  return isExcludedHost ? filterHostScopeMetadata(next, isExcludedHost) : next
}

function filterKeyedMap(
  result: unknown,
  fields: readonly string[],
  keepKey: (key: string, value: unknown) => boolean
): unknown {
  if (!isRecordRow(result)) {
    return result
  }
  const next: Row = { ...result }
  for (const field of fields) {
    const record = result[field]
    if (isRecordRow(record)) {
      next[field] = Object.fromEntries(
        Object.entries(record).filter(([key, value]) => keepKey(key, value))
      )
    }
  }
  return next
}

export async function filterRemoteHostsUnaryResult(
  runtime: RemoteHostAdmissionRuntime,
  methodName: string,
  result: unknown,
  originalParams: unknown,
  isOwnWslHost?: OwnWslHostLookup
): Promise<unknown> {
  if (!isRecordRow(result)) {
    return result
  }
  const index = await collectExcludedStoreIndex(runtime, isOwnWslHost)
  const hostSources: unknown[] = [result, originalParams]
  if (methodName === 'sidebarInputs.repoIcons' && runtime.repoIconDataUrls?.idsByRepo) {
    hostSources.push(runtime.repoIconDataUrls.idsByRepo())
  }
  const isExcludedHost = await resolveSyncHostExclusion(
    hostSources,
    isOwnWslHost,
    index.ownWslEnvironmentIds
  )
  const keepWorkspaceKey = (key: string): boolean =>
    !isExcludedWorkspaceSync(key, index, isExcludedHost)
  const keepRow = (row: Row): boolean => !isExcludedPolicyRow(row, index, isExcludedHost)

  switch (methodName) {
    case 'mobileRelay.hosts.list':
      return filterRowsField(result, 'hosts', (host) => host.wsl !== undefined)
    case 'mobileRelay.hosts.worktrees': {
      const hostId = isRecordRow(originalParams) ? nonEmptyText(originalParams.hostId) : undefined
      return isExcludedHost(hostId) ? { worktrees: null } : result
    }
    case 'mobileRelay.projectSections':
      return result.catalog
        ? {
            ...result,
            catalog: filterProjectSectionsCatalogForRemoteHosts(
              result.catalog,
              index,
              isExcludedHost
            )
          }
        : result
    case 'project.list':
      return filterProjectListResult(result, index)
    case 'projectHostSetup.list':
      return filterRowsField(
        result,
        'setups',
        (setup) => !index.excludedSetupIds.has(nonEmptyText(setup.id) ?? '') && keepRow(setup)
      )
    case 'automation.list':
      return filterAutomationListResult(result, originalParams, index, isExcludedHost)
    case 'automation.runs':
      return filterAutomationRunsResult(runtime, result, index, isExcludedHost)
    case 'bots.groups.list':
    case 'bots.groups.read':
    case 'bots.groups.create':
    case 'bots.groups.update':
    case 'bots.roster':
      return filterBotGroupsRemoteMembers(result, isExcludedHost)
    case 'pairedServerAsks.list':
      return filterRowsField(result, 'cards', keepRow)
    case 'pairedServerAsks.servers':
      return filterRowsField(result, 'servers', keepRow)
    case 'worktree.ps':
    case 'worktree.list':
    case 'worktree.detectedList':
      return filterRowsField(
        result,
        'worktrees',
        (row) =>
          keepRow(row) &&
          !isExcludedWorkspaceSync(
            nonEmptyText(row.id) ?? nonEmptyText(row.worktreeId),
            index,
            isExcludedHost,
            nonEmptyText(row.hostId) ?? nonEmptyText(row.executionHostId)
          ),
        isExcludedHost
      )
    case 'worktree.lineageList':
      return filterKeyedMap(
        result,
        ['lineage', 'workspaceLineage', 'crossStoreLineage'],
        keepWorkspaceKey
      )
    case 'repo.list':
      return filterKeyedMap(
        filterRowsField(result, 'repos', (repo) => !isExcludedRepoRowSync(repo, isExcludedHost)),
        ['repoIconIds'],
        (key) => !isHostQualifiedRepoKeyExcluded(key, index, isExcludedHost)
      )
    case 'folderWorkspace.list':
      return filterRowsField(
        result,
        'folderWorkspaces',
        (folder) =>
          keepRow(folder) &&
          !isExcludedWorkspaceSync(
            nonEmptyText(folder.id),
            index,
            isExcludedHost,
            nonEmptyText(folder.executionHostId) ?? nonEmptyText(folder.hostId)
          )
      )
    case 'projectGroup.list':
      return filterRowsField(result, 'groups', keepRow)
    case 'agent.list':
      return filterRowsField(result, 'agents', keepRow, isExcludedHost)
    case 'terminal.list':
      return filterRowsField(result, 'terminals', keepRow, isExcludedHost)
    case 'browser.tabList':
      return filterRowsField(result, 'tabs', keepRow)
    case 'session.tabs.listAll':
      return filterRowsField(result, 'snapshots', keepRow)
    case 'ssh.listTargets':
    case 'ssh.listTargetSummaries':
    case 'ssh.listEditableTargets':
      return { ...result, targets: [] }
    case 'ssh.listRemovedTargetLabels':
      return { ...result, labels: {} }
    case 'settings.get':
    case 'settings.update':
    case 'settings.updatePRBotAuthorOverride':
      return projectSettingsForExcludedRemoteHosts(result, isExcludedHost)
    case 'ui.get':
    case 'ui.set':
    case 'ui.setWorkspaceNotificationMuted':
      return projectUiStateForExcludedRemoteHosts(result, index, isExcludedHost)
    case 'sidebarInputs.desktopFacts':
      return filterDesktopSidebarFactsForRemoteHosts(result, index, isExcludedHost)
    case 'sidebarInputs.pairedServerRows':
      return filterPairedServerRowsForRemoteHosts(result, isExcludedHost)
    case 'sidebarInputs.workspaceRows':
      return filterKeyedMap(
        result,
        ['rows'],
        (key, value) => keepWorkspaceKey(key) && (!isRecordRow(value) || keepRow(value))
      )
    case 'sidebarInputs.activityFacts':
    case 'sidebarInputs.reviewFacts':
      return filterKeyedMap(
        result,
        ['workspaces', 'facts', 'byWorktreeId', 'byWorkspaceKey'],
        keepWorkspaceKey
      )
    case 'sidebarInputs.repoIcons': {
      const allowedIconIds = collectAllowedRepoIconIds(runtime, index, isExcludedHost)
      const withIcons = filterRepoIconsReplyArray(result, allowedIconIds)
      return filterKeyedMap(
        withIcons,
        ['idsByRepo'],
        (key) => !isHostQualifiedRepoKeyExcluded(key, index, isExcludedHost)
      )
    }
    case 'sidebarInputs.workspaceCreations':
      return Array.isArray(result.creations)
        ? filterRowsField(result, 'creations', keepRow)
        : filterKeyedMap(
            result,
            ['creations'],
            (key, value) => keepWorkspaceKey(key) && (!isRecordRow(value) || keepRow(value))
          )
    default:
      return result
  }
}
