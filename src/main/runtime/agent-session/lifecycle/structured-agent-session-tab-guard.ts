import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { ChatTabsPart } from '../../session-tabs/chat/chat-tabs-part'

/** Whether any teammate lists this chat in their own tabs on this host. */
export function isHeldInTeammateTab(
  sessionId: string,
  chats?: Pick<ChatTabsPart, 'chatTabPeople'>,
  teammateTabs?: ReadonlySet<string>
): boolean {
  return teammateTabs
    ? teammateTabs.has(sessionId)
    : (chats?.chatTabPeople(sessionId).some((person) => person !== 'owner') ?? false)
}

/** Automatic close requires a background chat with no teammate tab or draft to retire. */
export function isHeldInChatTab(
  store: Pick<StructuredAgentSessionHost['deps']['store'], 'isSessionInBackground'>,
  sessionId: string,
  chats?: Pick<ChatTabsPart, 'chatTabPeople'>,
  teammateTabs?: ReadonlySet<string>
): boolean {
  return !store.isSessionInBackground(sessionId) || isHeldInTeammateTab(sessionId, chats, teammateTabs)
}
