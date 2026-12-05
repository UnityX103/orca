import type { AgentSessionExecutionLocation } from '../agent-session-record'

/** Separate native/WSL/SSH workspace copies so one host cannot adjudicate another's lease. */
export function agentSessionScopeKey(location: AgentSessionExecutionLocation): string {
  const fields = [location.executionHostId, location.wslDistro ?? '', location.workspaceId]
  if (location.workspaceInstanceId) {
    fields.push(location.workspaceInstanceId)
  }
  return fields.join('\u0000')
}

export function agentSessionExecutionLocationsEqual(
  left: AgentSessionExecutionLocation,
  right: AgentSessionExecutionLocation
): boolean {
  return (
    agentSessionScopeKey(left) === agentSessionScopeKey(right) &&
    left.workspaceKind === right.workspaceKind
  )
}
