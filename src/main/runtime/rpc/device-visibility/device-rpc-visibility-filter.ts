import {
  hasDeviceNotificationFilter,
  isDeviceVisibilityRestricted,
  type DeviceAccessPolicy
} from '../../../../shared/remote-runtime/pairing/device-access-policy'
import {
  allowsDeviceNotification,
  collectDeviceWorkspaceScope,
  scopeHasWorkspace,
  type DeviceVisibilityRuntime,
  type DeviceWorkspaceScope
} from './device-visibility-scope'

export { createDeviceRpcStreamEmitterWrapper } from './device-rpc-stream-filter'

type Row = Record<string, unknown>

const isRow = (value: unknown): value is Row =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)

function keepRows(result: unknown, field: string, keep: (row: Row) => boolean): unknown {
  const rows = isRow(result) ? result[field] : undefined
  if (!isRow(result) || !Array.isArray(rows)) {
    return result
  }
  const kept = rows.filter((row) => isRow(row) && keep(row))
  return {
    ...result,
    [field]: kept,
    ...('totalCount' in result ? { totalCount: kept.length } : {})
  }
}

function keepKeyedRecords(
  result: unknown,
  fields: readonly string[],
  keepKey: (key: string) => boolean
): unknown {
  if (!isRow(result)) {
    return result
  }
  const next: Row = { ...result }
  for (const field of fields) {
    const record = result[field]
    if (isRow(record)) {
      next[field] = Object.fromEntries(Object.entries(record).filter(([key]) => keepKey(key)))
    }
  }
  return next
}

function keepGroupsAbove(result: unknown, groupIds: ReadonlySet<string>): unknown {
  const groups = isRow(result) && Array.isArray(result.groups) ? result.groups.filter(isRow) : []
  const byGroupId = new Map(groups.map((group) => [text(group.id), group]))
  const kept = new Set<string>()
  for (const id of groupIds) {
    for (let group = byGroupId.get(id); group;) {
      const groupId = text(group.id)
      if (!groupId || kept.has(groupId)) {
        break
      }
      kept.add(groupId)
      group = byGroupId.get(text(group.parentGroupId))
    }
  }
  return keepRows(result, 'groups', (group) => kept.has(text(group.id) ?? ''))
}

function filterWorktreePsResult(
  result: unknown,
  scope: DeviceWorkspaceScope,
  limit?: number
): unknown {
  if (!isRow(result) || !Array.isArray(result.worktrees)) {
    return result
  }
  const kept = result.worktrees.filter(
    (row) => isRow(row) && scopeHasWorkspace(scope, text(row.worktreeId))
  )
  const sliced = typeof limit === 'number' && limit > 0 ? kept.slice(0, limit) : kept
  return {
    ...result,
    worktrees: sliced,
    ...('totalCount' in result ? { totalCount: kept.length } : {}),
    ...('truncated' in result ? { truncated: kept.length > sliced.length } : {})
  }
}

function filterBotsListResult(result: unknown, scope: DeviceWorkspaceScope): unknown {
  if (!isRow(result)) {
    return result
  }
  const hasBot = (botId: string | undefined) => !!botId && scope.allowedBotIds.has(botId)
  const filtered = keepRows(result, 'bots', (row) => hasBot(text(row.id)))
  return isRow(filtered)
    ? keepKeyedRecords(filtered, ['waits', 'needsYou', 'pairedServerAsk'], hasBot)
    : filtered
}

function filterBotsRosterResult(result: unknown, scope: DeviceWorkspaceScope): unknown {
  if (!isRow(result)) {
    return result
  }
  const hasBot = (botId: string | undefined) => !!botId && scope.allowedBotIds.has(botId)
  const next = keepRows(result, 'bots', (row) => hasBot(text(row.id)))
  if (!isRow(next) || !Array.isArray(next.groups)) {
    return next
  }
  return keepRows(next, 'groups', (group) => {
    const members = Array.isArray(group.memberBotIds) ? group.memberBotIds : []
    return members.some((id) => hasBot(text(id)))
  })
}

function filterSidebarReadResult(result: unknown, scope: DeviceWorkspaceScope): unknown {
  if (!isRow(result) || !isRow(result.domains)) {
    return result
  }
  const hasWorkspace = (key: string) => scopeHasWorkspace(scope, key)
  const hasRepo = (repoId: string) => scope.repoIds.has(repoId)
  const domains: Row = { ...result.domains }
  for (const [domainName, value] of Object.entries(domains)) {
    if (!isRow(value)) {
      continue
    }
    if (domainName === 'workspaceRows' || domainName === 'rows') {
      domains[domainName] = keepKeyedRecords(value, ['rows'], hasWorkspace)
    } else if (domainName === 'activityFacts' || domainName === 'reviewFacts') {
      domains[domainName] = keepKeyedRecords(
        value,
        ['workspaces', 'facts', 'byWorktreeId', 'byWorkspaceKey'],
        hasWorkspace
      )
    } else if (domainName === 'repoIcons') {
      domains[domainName] = keepKeyedRecords(value, ['icons', 'idsByRepo'], hasRepo)
    } else if (domainName === 'pairedServerRows') {
      domains[domainName] = { ...value, rows: {} }
    }
  }
  return { ...result, domains }
}

/**
 * Adjusts incoming params for restricted devices so snapshot caches and pagination limits
 * never suppress allowed rows behind owner-only rows.
 */
export function prepareDeviceVisibilityParams(
  methodName: string,
  params: unknown,
  policy: DeviceAccessPolicy | undefined
): unknown {
  if (!isDeviceVisibilityRestricted(policy) || !isRow(params)) {
    return params
  }
  if (methodName === 'repo.list') {
    if (params.afterSnapshotId !== undefined) {
      const { afterSnapshotId: _dropped, ...rest } = params
      return rest
    }
    return params
  }
  if (methodName === 'worktree.ps') {
    const next: Row = { ...params }
    delete next.afterSnapshotId
    delete next.acceptRowDelta
    if (typeof params.limit === 'number') {
      next.limit = Number.MAX_SAFE_INTEGER
    }
    return next
  }
  if (
    (methodName === 'worktree.list' || methodName === 'terminal.list') &&
    typeof params.limit === 'number'
  ) {
    return { ...params, limit: Number.MAX_SAFE_INTEGER }
  }
  return params
}

function applyLimit(result: unknown, field: string, limit: unknown): unknown {
  if (typeof limit !== 'number' || limit <= 0 || !isRow(result) || !Array.isArray(result[field])) {
    return result
  }
  return { ...result, [field]: result[field].slice(0, limit) }
}

/** Filters unary RPC results at the dispatcher boundary for a paired device's access policy. */
export async function filterDeviceRpcUnaryResult(
  runtime: DeviceVisibilityRuntime,
  methodName: string,
  result: unknown,
  policy: DeviceAccessPolicy | undefined,
  originalParams?: unknown
): Promise<unknown> {
  if (!policy) {
    return result
  }
  if (
    methodName === 'notifications.getMissedSince' &&
    (isDeviceVisibilityRestricted(policy) || hasDeviceNotificationFilter(policy)) &&
    isRow(result) &&
    Array.isArray(result.notifications)
  ) {
    return {
      ...result,
      notifications: result.notifications.filter((entry) => {
        if (!isRow(entry) || entry.type !== 'notification') {
          return true
        }
        return allowsDeviceNotification(policy, { worktreeId: text(entry.worktreeId) }, runtime)
      })
    }
  }
  if (policy.visibility?.mode !== 'restricted') {
    return result
  }
  const scope = await collectDeviceWorkspaceScope(runtime, policy.visibility.allowedBotIds)
  const hasWorkspace = (id: string | null | undefined) => scopeHasWorkspace(scope, id)
  const limit = isRow(originalParams) ? originalParams.limit : undefined

  switch (methodName) {
    case 'bots.list':
      return filterBotsListResult(result, scope)
    case 'bots.roster':
      return filterBotsRosterResult(result, scope)
    case 'bots.chats.own':
      return keepRows(result, 'chats', (row) => {
        const botId = text(row.botId)
        return (
          (!!botId && scope.allowedBotIds.has(botId)) ||
          hasWorkspace(text(row.worktreeId) ?? text(row.workspaceId))
        )
      })
    case 'botGroups.list':
      return keepRows(result, 'groups', (group) => {
        const members = Array.isArray(group.memberBotIds) ? group.memberBotIds : []
        return members.some((id) => {
          const s = text(id)
          return !!s && scope.allowedBotIds.has(s)
        })
      })
    case 'repo.list':
      return keepKeyedRecords(
        keepRows(result, 'repos', (row) => scope.repoIds.has(text(row.id) ?? '')),
        ['repoIconIds'],
        (repoId) => scope.repoIds.has(repoId)
      )
    case 'worktree.list':
      return applyLimit(
        keepRows(result, 'worktrees', (row) => hasWorkspace(text(row.id))),
        'worktrees',
        limit
      )
    case 'worktree.detectedList':
      return keepRows(result, 'worktrees', (row) => hasWorkspace(text(row.id)))
    case 'worktree.ps':
      return filterWorktreePsResult(result, scope, typeof limit === 'number' ? limit : undefined)
    case 'worktree.lineageList':
      return keepKeyedRecords(
        result,
        ['lineage', 'workspaceLineage', 'crossStoreLineage'],
        hasWorkspace
      )
    case 'folderWorkspace.list':
      return keepRows(result, 'folderWorkspaces', (row) => hasWorkspace(`folder:${text(row.id)}`))
    case 'projectGroup.list':
      return keepGroupsAbove(result, scope.groupIds)
    case 'terminal.list':
      return applyLimit(
        keepRows(result, 'terminals', (row) => hasWorkspace(text(row.worktreeId))),
        'terminals',
        limit
      )
    case 'browser.tabList':
      return keepRows(result, 'tabs', (row) => hasWorkspace(text(row.worktreeId)))
    case 'agent.list':
      return keepRows(result, 'agents', (row) => hasWorkspace(text(row.worktreeId)))
    case 'session.tabs.listAll':
      return keepRows(result, 'snapshots', (row) => hasWorkspace(text(row.worktree)))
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
      return keepKeyedRecords(result, ['icons', 'idsByRepo'], (repoId) => scope.repoIds.has(repoId))
    case 'sidebarInputs.pairedServerRows':
      return isRow(result) ? { ...result, rows: {} } : result
    case 'sidebarInputs.workspaceCreations':
      return keepRows(result, 'creations', (row) =>
        hasWorkspace(text(row.worktreeId) ?? text(row.workspaceKey))
      )
    case 'sidebarInputs.read':
      return filterSidebarReadResult(result, scope)
    default:
      return result
  }
}
