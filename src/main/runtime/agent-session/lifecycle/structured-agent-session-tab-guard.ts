import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrcaRuntimeService } from '../../orca-runtime'

/** Whether any teammate lists this chat in their own tabs on this host. */
export function isHeldInTeammateTab(
  sessionId: string,
  runtime?: Pick<OrcaRuntimeService, 'chatTabPeople'>,
  teammateTabs?: ReadonlySet<string>
): boolean {
  return teammateTabs
    ? teammateTabs.has(sessionId)
    : (runtime?.chatTabPeople(sessionId).some((person) => person !== 'owner') ?? false)
}

/** Automatic close requires a background chat with no teammate tab or draft to retire. */
export function isHeldInChatTab(
  store: Pick<StructuredAgentSessionHost['deps']['store'], 'isSessionInBackground'>,
  sessionId: string,
  runtime?: Pick<OrcaRuntimeService, 'chatTabPeople'>,
  teammateTabs?: ReadonlySet<string>
): boolean {
  return (
    !store.isSessionInBackground(sessionId) || isHeldInTeammateTab(sessionId, runtime, teammateTabs)
  )
}
