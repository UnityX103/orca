import {
  hasDeviceNotificationFilter,
  isDeviceExcludingRemoteHosts,
  isDeviceVisibilityRestricted,
  type DeviceAccessPolicy
} from '../../../../shared/remote-runtime/pairing/device-access-policy'
import {
  allowsDeviceNotification,
  collectDeviceWorkspaceScope,
  scopeHasRepoKey,
  scopeHasWorkspace,
  type DeviceVisibilityRuntime,
  type DeviceWorkspaceScope
} from './device-visibility-scope'
import type { OwnWslHostLookup, RemoteHostAdmissionRuntime } from './device-remote-host-admission'
import { collectExcludedStoreIndex } from './device-remote-host-store-index'
import { filterRemoteHostsUnaryResult } from './device-remote-host-policy'
import {
  collectAllowedRepoIconIds,
  filterRepoIconsReplyArray,
  resolveSyncHostExclusion
} from './device-remote-host-sync-rules'
import { isExcludedNotificationRemoteHost } from './device-remote-host-stream-filter'
import {
  applyPostIntersectionLimit,
  filterBotGroupsForRestrictedScope,
  filterSidebarReadResult,
  isVisibilityRow,
  keepGroupsAbove,
  keepKeyedRecords,
  keepRows,
  visibilityText
} from './device-rpc-visibility-projection'

export { createDeviceRpcStreamEmitterWrapper } from './device-rpc-stream-filter'

type Row = Record<string, unknown>

function filterBotsListResult(result: unknown, scope: DeviceWorkspaceScope): unknown {
  if (!isVisibilityRow(result)) {
    return result
  }
  const hasBot = (botId: string | undefined) => !!botId && scope.allowedBotIds.has(botId)
  const filtered = keepRows(result, 'bots', (row) => hasBot(visibilityText(row.id)))
  if (!isVisibilityRow(filtered)) {
    return filtered
  }
  const keyed = keepKeyedRecords(filtered, ['waits', 'needsYou', 'pairedServerAsk'], hasBot)
  if (isVisibilityRow(keyed) && Array.isArray(keyed.pairedServerAskBotIds)) {
    return {
      ...keyed,
      pairedServerAskBotIds: keyed.pairedServerAskBotIds.filter((id) => hasBot(visibilityText(id)))
    }
  }
  return keyed
}

function filterBotsRosterResult(result: unknown, scope: DeviceWorkspaceScope): unknown {
  if (!isVisibilityRow(result)) {
    return result
  }
  const hasBot = (botId: string | undefined) => !!botId && scope.allowedBotIds.has(botId)
  const next = keepRows(result, 'bots', (row) => hasBot(visibilityText(row.id)))
  return filterBotGroupsForRestrictedScope(next, scope.allowedBotIds)
}

/**
 * Adjusts incoming params for restricted or remote-host-excluding devices so snapshot caches
 * and default/explicit pagination limits never suppress allowed rows behind filtered-out rows.
 */
export function prepareDeviceVisibilityParams(
  methodName: string,
  params: unknown,
  policy: DeviceAccessPolicy | undefined
): unknown {
  if (!isDeviceVisibilityRestricted(policy) && !isDeviceExcludingRemoteHosts(policy)) {
    return params
  }
  const base: Row = isVisibilityRow(params) ? { ...params } : {}
  if (methodName === 'repo.list') {
    if (isVisibilityRow(params) && params.afterSnapshotId !== undefined) {
      delete base.afterSnapshotId
      return base
    }
    return params
  }
  if (methodName === 'worktree.ps') {
    delete base.afterSnapshotId
    delete base.acceptRowDelta
    base.limit = Number.MAX_SAFE_INTEGER
    return base
  }
  if (methodName === 'worktree.list' || methodName === 'terminal.list') {
    base.limit = Number.MAX_SAFE_INTEGER
    return base
  }
  return params
}

async function filterRestrictedRepoIcons(
  runtime: DeviceVisibilityRuntime & RemoteHostAdmissionRuntime,
  result: unknown,
  scope: DeviceWorkspaceScope,
  isOwnWslHost?: OwnWslHostLookup
): Promise<unknown> {
  if (!isVisibilityRow(result)) {
    return result
  }
  let next: unknown = result
  if (Array.isArray(result.icons)) {
    const index = await collectExcludedStoreIndex(runtime, isOwnWslHost)
    const isExcludedHost = await resolveSyncHostExclusion(
      [result, runtime.repoIconDataUrls?.idsByRepo?.()],
      isOwnWslHost,
      index.ownWslEnvironmentIds
    )
    const allowedIconIds = collectAllowedRepoIconIds(runtime, index, isExcludedHost, scope.repoIds)
    next = filterRepoIconsReplyArray(result, allowedIconIds)
  }
  return keepKeyedRecords(next, ['idsByRepo'], (key) => scopeHasRepoKey(scope, key))
}

function creationMatchesScope(key: string, value: unknown, scope: DeviceWorkspaceScope): boolean {
  if (scopeHasWorkspace(scope, key)) {
    return true
  }
  if (!isVisibilityRow(value)) {
    return false
  }
  const wt = visibilityText(value.worktreeId) ?? visibilityText(value.workspaceKey)
  if (wt) {
    return scopeHasWorkspace(scope, wt)
  }
  const repoId = visibilityText(value.repoId)
  return !!repoId && scope.repoIds.has(repoId)
}

async function applyRestrictedVisibilityUnary(
  runtime: DeviceVisibilityRuntime & RemoteHostAdmissionRuntime,
  methodName: string,
  result: unknown,
  scope: DeviceWorkspaceScope,
  isOwnWslHost?: OwnWslHostLookup
): Promise<unknown> {
  const hasWorkspace = (id: string | null | undefined) => scopeHasWorkspace(scope, id)
  switch (methodName) {
    case 'bots.list':
      return filterBotsListResult(result, scope)
    case 'bots.roster':
      return filterBotsRosterResult(result, scope)
    case 'bots.chats.own':
      return keepRows(result, 'chats', (row) => {
        const botId = visibilityText(row.botId)
        return (
          (!!botId && scope.allowedBotIds.has(botId)) ||
          hasWorkspace(visibilityText(row.worktreeId) ?? visibilityText(row.workspaceId))
        )
      })
    case 'bots.groups.list':
      return filterBotGroupsForRestrictedScope(result, scope.allowedBotIds)
    case 'repo.list':
      return keepKeyedRecords(
        keepRows(result, 'repos', (row) => scope.repoIds.has(visibilityText(row.id) ?? '')),
        ['repoIconIds'],
        (key) => scopeHasRepoKey(scope, key)
      )
    case 'worktree.list':
    case 'worktree.detectedList':
      return keepRows(result, 'worktrees', (row) => hasWorkspace(visibilityText(row.id)))
    case 'worktree.ps':
      return keepRows(result, 'worktrees', (row) => hasWorkspace(visibilityText(row.worktreeId)))
    case 'worktree.lineageList':
      return keepKeyedRecords(
        result,
        ['lineage', 'workspaceLineage', 'crossStoreLineage'],
        hasWorkspace
      )
    case 'folderWorkspace.list':
      return keepRows(result, 'folderWorkspaces', (row) =>
        hasWorkspace(`folder:${visibilityText(row.id)}`)
      )
    case 'projectGroup.list':
      return keepGroupsAbove(result, scope.groupIds)
    case 'terminal.list':
      return keepRows(result, 'terminals', (row) => hasWorkspace(visibilityText(row.worktreeId)))
    case 'browser.tabList':
      return keepRows(result, 'tabs', (row) => hasWorkspace(visibilityText(row.worktreeId)))
    case 'agent.list':
      return keepRows(result, 'agents', (row) => hasWorkspace(visibilityText(row.worktreeId)))
    case 'session.tabs.listAll':
      return keepRows(result, 'snapshots', (row) => hasWorkspace(visibilityText(row.worktree)))
    case 'sidebarInputs.workspaceRows':
      return keepKeyedRecords(result, ['rows'], hasWorkspace)
    case 'sidebarInputs.activityFacts':
    case 'sidebarInputs.reviewFacts':
      return keepKeyedRecords(
        result,
        ['workspaces', 'facts', 'byWorktreeId', 'byWorkspaceKey'],
        hasWorkspace
      )
    case 'sidebarInputs.repoIcons':
      return filterRestrictedRepoIcons(runtime, result, scope, isOwnWslHost)
    case 'sidebarInputs.pairedServerRows':
      return isVisibilityRow(result)
        ? {
            ...result,
            ...('rows' in result ? { rows: {} } : {}),
            ...('servers' in result ? { servers: [] } : {})
          }
        : result
    case 'sidebarInputs.workspaceCreations':
      return isVisibilityRow(result) && Array.isArray(result.creations)
        ? keepRows(result, 'creations', (row) => creationMatchesScope('', row, scope))
        : keepKeyedRecords(result, ['creations'], (key, value) =>
            creationMatchesScope(key, value, scope)
          )
    case 'sidebarInputs.read':
      return filterSidebarReadResult(result, scope)
    default:
      return result
  }
}

/** Filters unary RPC results at the dispatcher boundary for a paired device's access policy. */
export async function filterDeviceRpcUnaryResult(
  runtime: DeviceVisibilityRuntime & RemoteHostAdmissionRuntime,
  methodName: string,
  result: unknown,
  policy: DeviceAccessPolicy | undefined,
  originalParams?: unknown,
  options?: { isOwnWslHost?: OwnWslHostLookup }
): Promise<unknown> {
  if (!policy) {
    return result
  }
  const excludeRemote = isDeviceExcludingRemoteHosts(policy)
  const restricted = isDeviceVisibilityRestricted(policy)
  if (
    methodName === 'notifications.getMissedSince' &&
    (excludeRemote || restricted || hasDeviceNotificationFilter(policy)) &&
    isVisibilityRow(result) &&
    Array.isArray(result.notifications)
  ) {
    const notifications: unknown[] = []
    for (const entry of result.notifications) {
      if (!isVisibilityRow(entry) || entry.type !== 'notification') {
        notifications.push(entry)
        continue
      }
      if (
        excludeRemote &&
        (await isExcludedNotificationRemoteHost(entry, runtime, options?.isOwnWslHost))
      ) {
        continue
      }
      if (
        (restricted || hasDeviceNotificationFilter(policy)) &&
        !allowsDeviceNotification(policy, { worktreeId: visibilityText(entry.worktreeId) }, runtime)
      ) {
        continue
      }
      notifications.push(entry)
    }
    return { ...result, notifications }
  }
  let current = excludeRemote
    ? await filterRemoteHostsUnaryResult(
        runtime,
        methodName,
        result,
        originalParams,
        options?.isOwnWslHost
      )
    : result
  if (restricted && policy.visibility?.mode === 'restricted') {
    const scope = await collectDeviceWorkspaceScope(runtime, policy.visibility.allowedBotIds)
    current = await applyRestrictedVisibilityUnary(
      runtime,
      methodName,
      current,
      scope,
      options?.isOwnWslHost
    )
  }
  if (excludeRemote || restricted) {
    current = applyPostIntersectionLimit(methodName, current, originalParams)
  }
  return current
}
