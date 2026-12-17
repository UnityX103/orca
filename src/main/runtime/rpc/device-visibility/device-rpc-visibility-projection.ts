import { DEFAULT_TERMINAL_LIST_LIMIT } from '../../terminal/query/terminal-list-limit'
import { remapDeferredCatalogIcons } from './device-remote-host-sync-rules'
import { pruneTerminalVisualLayouts } from './device-rpc-visual-layout-prune'
import {
  scopeHasRepoKey,
  scopeHasWorkspace,
  type DeviceWorkspaceScope
} from './device-visibility-scope'

type Row = Record<string, unknown>

export const isVisibilityRow = (value: unknown): value is Row =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
export const visibilityText = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined

const DEFAULT_LIST_LIMITS: Record<string, number> = {
  'worktree.ps': DEFAULT_TERMINAL_LIST_LIMIT,
  'worktree.list': DEFAULT_TERMINAL_LIST_LIMIT,
  'terminal.list': DEFAULT_TERMINAL_LIST_LIMIT
}

export function keepRows(result: unknown, field: string, keep: (row: Row) => boolean): unknown {
  const rows = isVisibilityRow(result) ? result[field] : undefined
  if (!isVisibilityRow(result) || !Array.isArray(rows)) {
    return result
  }
  const kept: Row[] = []
  const oldToNewIndex = new Map<number, number>()
  rows.forEach((row, oldIndex) => {
    if (isVisibilityRow(row) && keep(row)) {
      oldToNewIndex.set(oldIndex, kept.length)
      kept.push(row)
    }
  })
  return remapDeferredCatalogIcons(
    {
      ...result,
      [field]: kept,
      ...('totalCount' in result ? { totalCount: kept.length } : {})
    },
    oldToNewIndex
  )
}

export function keepKeyedRecords(
  result: unknown,
  fields: readonly string[],
  keepKey: (key: string, value: unknown) => boolean
): unknown {
  if (!isVisibilityRow(result)) {
    return result
  }
  const next: Row = { ...result }
  for (const field of fields) {
    const record = result[field]
    if (isVisibilityRow(record)) {
      next[field] = Object.fromEntries(
        Object.entries(record).filter(([key, value]) => keepKey(key, value))
      )
    }
  }
  return next
}

export function keepGroupsAbove(result: unknown, groupIds: ReadonlySet<string>): unknown {
  const groups =
    isVisibilityRow(result) && Array.isArray(result.groups)
      ? result.groups.filter(isVisibilityRow)
      : []
  const byGroupId = new Map(groups.map((group) => [visibilityText(group.id), group]))
  const kept = new Set<string>()
  for (const id of groupIds) {
    for (let group = byGroupId.get(id); group;) {
      const groupId = visibilityText(group.id)
      if (!groupId || kept.has(groupId)) {
        break
      }
      kept.add(groupId)
      group = byGroupId.get(visibilityText(group.parentGroupId))
    }
  }
  return keepRows(result, 'groups', (group) => kept.has(visibilityText(group.id) ?? ''))
}

function projectRestrictedBotGroup(group: Row, allowedBotIds: ReadonlySet<string>): Row | null {
  const members = Array.isArray(group.members)
    ? group.members.filter(
        (member) => isVisibilityRow(member) && allowedBotIds.has(visibilityText(member.botId) ?? '')
      )
    : []
  if (members.length === 0) {
    return null
  }
  const next: Row = { ...group, members }
  if ('remoteMembers' in group) {
    next.remoteMembers = []
  }
  if ('formerSessionIds' in group) {
    next.formerSessionIds = []
  }
  if (Array.isArray(group.threads)) {
    next.threads = group.threads
      .map((thread): Row | null => {
        if (!isVisibilityRow(thread) || !Array.isArray(thread.members)) {
          return null
        }
        const keptMembers = thread.members.filter(
          (member) =>
            isVisibilityRow(member) && allowedBotIds.has(visibilityText(member.botId) ?? '')
        )
        if (keptMembers.length === 0) {
          return null
        }
        return {
          ...thread,
          members: keptMembers,
          ...('formerSessionIds' in thread ? { formerSessionIds: [] } : {})
        }
      })
      .filter((thread): thread is Row => thread !== null)
  }
  if (
    isVisibilityRow(group.replyMode) &&
    group.replyMode.kind === 'bot' &&
    !allowedBotIds.has(visibilityText(group.replyMode.botId) ?? '')
  ) {
    next.replyMode = { kind: 'mentions' }
  }
  return next
}

export function filterBotGroupsForRestrictedScope(
  result: unknown,
  allowedBotIds: ReadonlySet<string>
): unknown {
  if (!isVisibilityRow(result)) {
    return result
  }
  if (Array.isArray(result.groups)) {
    const groups = result.groups
      .map((group) =>
        isVisibilityRow(group) ? projectRestrictedBotGroup(group, allowedBotIds) : null
      )
      .filter((group): group is Row => group !== null)
    return {
      ...result,
      groups,
      ...('totalCount' in result ? { totalCount: groups.length } : {})
    }
  }
  return result
}

export function filterSidebarReadResult(result: unknown, scope: DeviceWorkspaceScope): unknown {
  if (!isVisibilityRow(result) || !isVisibilityRow(result.domains)) {
    return result
  }
  const hasWorkspace = (key: string) => scopeHasWorkspace(scope, key)
  const hasRepo = (key: string) => scopeHasRepoKey(scope, key)
  const domains: Row = { ...result.domains }
  for (const [domainName, value] of Object.entries(domains)) {
    if (!isVisibilityRow(value)) {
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
      domains[domainName] = keepKeyedRecords(value, ['idsByRepo'], hasRepo)
    } else if (domainName === 'pairedServerRows') {
      domains[domainName] = {
        ...value,
        ...('rows' in value ? { rows: {} } : {}),
        ...('servers' in value ? { servers: [] } : {})
      }
    }
  }
  return { ...result, domains }
}

export function applyPostIntersectionLimit(
  methodName: string,
  result: unknown,
  originalParams: unknown
): unknown {
  const defaultLimit = DEFAULT_LIST_LIMITS[methodName]
  if (defaultLimit === undefined || !isVisibilityRow(result)) {
    return result
  }
  const field = methodName === 'terminal.list' ? 'terminals' : 'worktrees'
  const items = result[field]
  if (!Array.isArray(items)) {
    return result
  }
  const requestedLimit =
    isVisibilityRow(originalParams) &&
    typeof originalParams.limit === 'number' &&
    originalParams.limit > 0
      ? originalParams.limit
      : defaultLimit
  const sliced = items.slice(0, requestedLimit)
  const next: Row = {
    ...result,
    [field]: sliced,
    ...('totalCount' in result ? { totalCount: items.length } : {}),
    ...('truncated' in result ? { truncated: items.length > sliced.length } : {})
  }
  if (methodName === 'terminal.list') {
    const keptHandles = new Set(
      sliced
        .map((row) => (isVisibilityRow(row) ? visibilityText(row.handle) : undefined))
        .filter((handle): handle is string => Boolean(handle))
    )
    const keptWorktreeIds = new Set(
      sliced
        .map((row) => (isVisibilityRow(row) ? visibilityText(row.worktreeId) : undefined))
        .filter((id): id is string => Boolean(id))
    )
    if (Array.isArray(next.visualLayouts)) {
      next.visualLayouts = pruneTerminalVisualLayouts(
        next.visualLayouts,
        keptHandles,
        keptWorktreeIds
      )
    }
    if (isVisibilityRow(next.topologyRevisions)) {
      next.topologyRevisions = Object.fromEntries(
        Object.entries(next.topologyRevisions).filter(([worktreeId]) =>
          keptWorktreeIds.has(worktreeId)
        )
      )
    }
  }
  return next
}
