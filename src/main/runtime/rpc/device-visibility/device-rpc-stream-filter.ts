import {
  hasDeviceNotificationFilter,
  type DeviceAccessPolicy
} from '../../../../shared/remote-runtime/pairing/device-access-policy'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { toWireWorkspaceId } from '../../session-tabs/person/person-workspace-target'
import { ptyWorkspaceOf } from '../../terminal/records/pty-audience'
import {
  allowsDeviceNotification,
  collectDeviceWorkspaceScope,
  EMPTY_DEVICE_WORKSPACE_SCOPE,
  resolveNotificationOwnerBotId,
  scopeHasWorkspace,
  type DeviceVisibilityRuntime,
  type DeviceWorkspaceScope
} from './device-visibility-scope'

type Row = Record<string, unknown>

const isRow = (value: unknown): value is Row =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)

const DROPPED_CLIENT_EVENTS = new Set([
  'activateWorktree',
  'sshStateChanged',
  'relayHostsChanged',
  'relayHostRowsChanged',
  'settingsChanged',
  'workspaceViewChanged',
  'automationsChanged',
  'agentCliUpdateFinished',
  'mcpServersChanged',
  'browserProfilesChanged',
  'workspaceCleanupRunFinished',
  'peerMailReturned',
  'notificationAttentionAcknowledged',
  'nativeChatLaunchDraftResolved'
])

function filterSessionStatusEvent(
  event: unknown,
  scope: DeviceWorkspaceScope,
  runtime: DeviceVisibilityRuntime
): unknown {
  if (!isRow(event)) {
    return event
  }
  const sessionVisible = (session: Row): boolean => {
    const location = isRow(session.location) ? session.location : null
    const workspaceId =
      text(location?.workspaceId) ?? text(session.workspaceId) ?? text(session.worktreeId)
    if (workspaceId) {
      return scopeHasWorkspace(scope, workspaceId)
    }
    const sid = text(session.sessionId)
    if (!sid) {
      return false
    }
    const convWorkspace =
      getStructuredAgentSessionHost()?.deps?.store.getConversation(sid)?.location.workspaceId
    if (!convWorkspace) {
      return false
    }
    if (scopeHasWorkspace(scope, convWorkspace)) {
      return true
    }
    const owner = resolveNotificationOwnerBotId(runtime, convWorkspace)
    return !!owner && scope.allowedBotIds.has(owner)
  }

  if (event.type === 'snapshot' && Array.isArray(event.sessions)) {
    const sessions = event.sessions.filter(isRow).filter(sessionVisible)
    const visibleIds = new Set(sessions.map((entry) => text(entry.sessionId) ?? ''))
    const next: Row = { ...event, sessions }
    if (Array.isArray(event.conversationNames)) {
      next.conversationNames = event.conversationNames.filter(
        (note) => isRow(note) && visibleIds.has(text(note.sessionId) ?? '')
      )
    }
    return next
  }
  if (isRow(event.session)) {
    return sessionVisible(event.session) ? event : null
  }
  if (typeof event.sessionId === 'string') {
    const convWorkspace = getStructuredAgentSessionHost()?.deps?.store.getConversation(
      event.sessionId
    )?.location.workspaceId
    return convWorkspace && scopeHasWorkspace(scope, convWorkspace) ? event : null
  }
  return event
}

function filterSessionTabsEvent(event: unknown, scope: DeviceWorkspaceScope): unknown {
  if (!isRow(event)) {
    return event
  }
  if (event.type === 'census' && Array.isArray(event.snapshots)) {
    return {
      ...event,
      snapshots: event.snapshots.filter(
        (snapshot) => isRow(snapshot) && scopeHasWorkspace(scope, text(snapshot.worktree))
      )
    }
  }
  if (event.type === 'updated' && typeof event.worktree === 'string') {
    return scopeHasWorkspace(scope, event.worktree) ? event : null
  }
  return event
}

function filterLayoutEvent(event: unknown, scope: DeviceWorkspaceScope): unknown {
  if (!isRow(event)) {
    return event
  }
  if ((event.type === 'snapshot' || event.type === 'records') && Array.isArray(event.workspaces)) {
    return {
      ...event,
      workspaces: event.workspaces.filter(
        (entry) => isRow(entry) && scopeHasWorkspace(scope, text(entry.key))
      )
    }
  }
  if (typeof event.key === 'string') {
    return scopeHasWorkspace(scope, event.key) ? event : null
  }
  return event
}

function filterClientEvent(
  event: unknown,
  scope: DeviceWorkspaceScope,
  runtime: DeviceVisibilityRuntime
): unknown {
  if (!isRow(event)) {
    return event
  }
  const type = text(event.type)
  if (!type || DROPPED_CLIENT_EVENTS.has(type)) {
    return type ? null : event
  }
  const hasWorkspace = (id: string | null | undefined): boolean => {
    if (!id) {
      return false
    }
    if (scopeHasWorkspace(scope, id)) {
      return true
    }
    const owner = resolveNotificationOwnerBotId(runtime, id)
    return !!owner && scope.allowedBotIds.has(owner)
  }
  switch (type) {
    case 'worktreesChanged': {
      const repoId = text(event.repoId)
      if (!repoId || !scope.repoIds.has(repoId)) {
        return null
      }
      return Array.isArray(event.sortOrders)
        ? {
            ...event,
            sortOrders: event.sortOrders.filter(
              (row) => isRow(row) && hasWorkspace(text(row.worktreeId))
            )
          }
        : event
    }
    case 'gitStatusChanged': {
      const repoId = text(event.repoId)
      if (!repoId || !scope.repoIds.has(repoId)) {
        return null
      }
      if (Array.isArray(event.worktreeIds)) {
        const worktreeIds = event.worktreeIds.filter((id) => hasWorkspace(text(id)))
        return worktreeIds.length === 0 ? null : { ...event, worktreeIds }
      }
      return event
    }
    case 'pullRequestChanged':
    case 'linearLinkedIssueUpdated':
    case 'workspaceMetadataSet':
      return hasWorkspace(text(event.worktreeId)) ? event : null
    case 'promptStashChanged': {
      const workspaceId = text(event.workspaceId)
      return workspaceId && hasWorkspace(workspaceId) ? event : null
    }
    case 'worktreeTerminalSleepState': {
      const rawId = text(event.worktreeId)
      return hasWorkspace(rawId ? toWireWorkspaceId(rawId) : undefined) ? event : null
    }
    case 'terminalSideEffects': {
      const batch = isRow(event.batch) ? event.batch : null
      const ptyId = text(batch?.ptyId)
      const filed = text(batch?.worktreeId) ?? (ptyId ? ptyWorkspaceOf(ptyId) : undefined)
      return hasWorkspace(filed ? toWireWorkspaceId(filed) : undefined) ? event : null
    }
    case 'orchestrationSessionWorkersChanged': {
      const sid = text(event.sessionId)
      const ws = sid
        ? getStructuredAgentSessionHost()?.deps?.store.getConversation(sid)?.location.workspaceId
        : undefined
      return hasWorkspace(ws) ? event : null
    }
    case 'botsChanged': {
      if (Array.isArray(event.botIds)) {
        const botIds = event.botIds.filter((id) => {
          const s = text(id)
          return !!s && scope.allowedBotIds.has(s)
        })
        return botIds.length === 0 ? null : { ...event, botIds }
      }
      return event
    }
    default:
      return event
  }
}

const HANDLED_VISIBILITY_STREAMS = new Set([
  'runtime.clientEvents.subscribe',
  'session.tabs.subscribeAll',
  'agentSession.subscribeStatus',
  'layout.subscribe'
])

/** Wraps a streaming RPC emitter so live events respect visibility & notification rules. */
export async function createDeviceRpcStreamEmitterWrapper(
  runtime: DeviceVisibilityRuntime,
  methodName: string,
  policy: DeviceAccessPolicy | undefined
): Promise<((chunk: unknown) => unknown) | null> {
  if (!policy) {
    return null
  }
  if (
    methodName === 'notifications.subscribe' &&
    (policy.visibility?.mode === 'restricted' || hasDeviceNotificationFilter(policy))
  ) {
    return (chunk) => {
      if (!isRow(chunk) || chunk.type !== 'notification') {
        return chunk
      }
      return allowsDeviceNotification(policy, { worktreeId: text(chunk.worktreeId) }, runtime)
        ? chunk
        : null
    }
  }
  if (policy.visibility?.mode !== 'restricted' || !HANDLED_VISIBILITY_STREAMS.has(methodName)) {
    return null
  }
  const allowedBotIds = policy.visibility.allowedBotIds
  let scope: DeviceWorkspaceScope =
    allowedBotIds.length > 0
      ? await collectDeviceWorkspaceScope(runtime, allowedBotIds)
      : EMPTY_DEVICE_WORKSPACE_SCOPE
  let refreshing = false
  const refreshScope = (): void => {
    if (refreshing || allowedBotIds.length === 0) {
      return
    }
    refreshing = true
    void collectDeviceWorkspaceScope(runtime, allowedBotIds)
      .then((next) => {
        scope = next
      })
      .catch(() => undefined)
      .finally(() => {
        refreshing = false
      })
  }

  return (chunk) => {
    switch (methodName) {
      case 'runtime.clientEvents.subscribe': {
        const type = isRow(chunk) ? text(chunk.type) : undefined
        if (
          type === 'worktreesChanged' ||
          type === 'reposChanged' ||
          type === 'agentOrchestrationChanged' ||
          type === 'botsChanged'
        ) {
          refreshScope()
        }
        return filterClientEvent(chunk, scope, runtime)
      }
      case 'session.tabs.subscribeAll':
        return filterSessionTabsEvent(chunk, scope)
      case 'agentSession.subscribeStatus':
        return filterSessionStatusEvent(chunk, scope, runtime)
      case 'layout.subscribe':
        return filterLayoutEvent(chunk, scope)
      default:
        return chunk
    }
  }
}
