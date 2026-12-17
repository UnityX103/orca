import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { toWireWorkspaceId } from '../../session-tabs/person/person-workspace-target'
import { ptyWorkspaceOf } from '../../terminal/records/pty-audience'
import {
  isExcludedConnectionId,
  isRecordRow,
  nonEmptyText,
  type ExcludedStoreIndex
} from './device-remote-host-index'

type Row = Record<string, unknown>
export type AsyncHostPredicate = (hostId: string | null | undefined) => Promise<boolean>

async function filterArrayAsync<T>(
  items: readonly T[],
  keep: (item: T) => Promise<boolean>
): Promise<T[]> {
  const result: T[] = []
  for (const item of items) {
    if (await keep(item)) {
      result.push(item)
    }
  }
  return result
}

export async function filterRemoteHostClientEvent(
  event: Row,
  index: ExcludedStoreIndex,
  isExcludedHost: AsyncHostPredicate,
  isExcludedWorkspace: AsyncHostPredicate
): Promise<unknown> {
  const type = nonEmptyText(event.type)
  if (!type) {
    return event
  }
  switch (type) {
    case 'ready': {
      if (!isRecordRow(event.snapshot)) {
        return event
      }
      const snapshot: Row = { ...event.snapshot }
      if ('sshStates' in snapshot) {
        snapshot.sshStates = []
      }
      if (Array.isArray(snapshot.repos)) {
        snapshot.repos = await filterArrayAsync(snapshot.repos, async (row) => {
          if (!isRecordRow(row)) {
            return false
          }
          const repoId = nonEmptyText(row.id)
          return !(
            (repoId && index.excludedRepoIds.has(repoId)) ||
            (await isExcludedHost(nonEmptyText(row.executionHostId))) ||
            isExcludedConnectionId(nonEmptyText(row.connectionId))
          )
        })
      }
      return { ...event, snapshot }
    }
    case 'sshStateChanged':
      return null
    case 'relayHostRowsChanged':
      return (await isExcludedHost(nonEmptyText(event.hostId))) ? null : event
    case 'automationsChanged':
      return isRecordRow(event.selector) && event.selector.kind === 'ssh' ? null : event
    case 'worktreesChanged': {
      const repoId = nonEmptyText(event.repoId)
      if (repoId && index.excludedRepoIds.has(repoId)) {
        return null
      }
      if (!Array.isArray(event.sortOrders)) {
        return event
      }
      const sortOrders = await filterArrayAsync(
        event.sortOrders,
        async (row) =>
          isRecordRow(row) && !(await isExcludedWorkspace(nonEmptyText(row.worktreeId)))
      )
      return { ...event, sortOrders }
    }
    case 'gitStatusChanged': {
      const repoId = nonEmptyText(event.repoId)
      if (repoId && index.excludedRepoIds.has(repoId)) {
        return null
      }
      if (!Array.isArray(event.worktreeIds)) {
        return event
      }
      const worktreeIds = await filterArrayAsync(
        event.worktreeIds,
        async (id) => !(await isExcludedWorkspace(nonEmptyText(id)))
      )
      return worktreeIds.length === 0 ? null : { ...event, worktreeIds }
    }
    case 'activateWorktree': {
      const repoId = nonEmptyText(event.repoId)
      return (repoId && index.excludedRepoIds.has(repoId)) ||
        (await isExcludedWorkspace(nonEmptyText(event.worktreeId)))
        ? null
        : event
    }
    case 'pullRequestChanged':
    case 'linearLinkedIssueUpdated':
    case 'workspaceMetadataSet':
      return (await isExcludedWorkspace(nonEmptyText(event.worktreeId))) ? null : event
    case 'promptStashChanged':
      return (await isExcludedWorkspace(nonEmptyText(event.workspaceId))) ? null : event
    case 'worktreeTerminalSleepState': {
      const rawId = nonEmptyText(event.worktreeId)
      return rawId && (await isExcludedWorkspace(toWireWorkspaceId(rawId))) ? null : event
    }
    case 'terminalSideEffects': {
      const batch = isRecordRow(event.batch) ? event.batch : null
      const ptyId = nonEmptyText(batch?.ptyId)
      const filed = nonEmptyText(batch?.worktreeId) ?? (ptyId ? ptyWorkspaceOf(ptyId) : undefined)
      return filed && (await isExcludedWorkspace(toWireWorkspaceId(filed))) ? null : event
    }
    case 'orchestrationSessionWorkersChanged': {
      const sid = nonEmptyText(event.sessionId)
      const ws = sid
        ? getStructuredAgentSessionHost()?.deps?.store.getConversation(sid)?.location.workspaceId
        : undefined
      return ws && (await isExcludedWorkspace(ws)) ? null : event
    }
    default:
      return event
  }
}

export async function filterRemoteHostSessionStatusEvent(
  event: Row,
  isExcludedHost: AsyncHostPredicate,
  isExcludedWorkspace: AsyncHostPredicate
): Promise<unknown> {
  const sessionAllowed = async (session: Row): Promise<boolean> => {
    const location = isRecordRow(session.location) ? session.location : null
    if (
      (await isExcludedHost(nonEmptyText(location?.executionHostId))) ||
      (await isExcludedHost(nonEmptyText(session.executionHostId)))
    ) {
      return false
    }
    const ws =
      nonEmptyText(location?.workspaceId) ??
      nonEmptyText(session.workspaceId) ??
      nonEmptyText(session.worktreeId)
    if (ws) {
      return !(await isExcludedWorkspace(ws))
    }
    const sid = nonEmptyText(session.sessionId)
    if (sid) {
      const conv = getStructuredAgentSessionHost()?.deps?.store.getConversation(sid)
      if (
        (await isExcludedHost(conv?.location.executionHostId)) ||
        (await isExcludedWorkspace(conv?.location.workspaceId))
      ) {
        return false
      }
    }
    return true
  }
  if (event.type === 'snapshot' && Array.isArray(event.sessions)) {
    const sessions = await filterArrayAsync(event.sessions.filter(isRecordRow), sessionAllowed)
    const visibleIds = new Set(sessions.map((s) => nonEmptyText(s.sessionId) ?? ''))
    const next: Row = { ...event, sessions }
    if (Array.isArray(event.conversationNames)) {
      next.conversationNames = event.conversationNames.filter(
        (note) => isRecordRow(note) && visibleIds.has(nonEmptyText(note.sessionId) ?? '')
      )
    }
    return next
  }
  if (isRecordRow(event.session)) {
    return (await sessionAllowed(event.session)) ? event : null
  }
  if (typeof event.sessionId === 'string') {
    const conv = getStructuredAgentSessionHost()?.deps?.store.getConversation(event.sessionId)
    if (
      (await isExcludedHost(conv?.location.executionHostId)) ||
      (await isExcludedWorkspace(conv?.location.workspaceId))
    ) {
      return null
    }
  }
  return event
}
