import { parseExecutionHostId } from '../execution-host/execution-host'
import { sliceAtGraphemeCodeUnitLimit } from '../text/surrogate-safe-text-slice'
import {
  MOBILE_PUSH_SOURCES,
  type MobilePushAgentState,
  type MobilePushFilter
} from './mobile-push-contract'

type AlertEvent = {
  type: string
  source?: string
  agentState?: string
  desktopAllowed?: boolean
  desktopAway?: boolean
  notificationSeq?: number
  notificationEpoch?: string
  executionHost?: string
  workspaceExecutionHostId?: string | null
  title?: string
  body?: string
}

export function isRemoteNotificationExecutionHost(
  executionHost?: string | null,
  workspaceExecutionHostId?: string | null
): boolean {
  const candidate = executionHost ?? workspaceExecutionHostId
  if (!candidate) {
    return false
  }
  const parsed = parseExecutionHostId(candidate)
  return parsed !== null && (parsed.kind === 'runtime' || parsed.kind === 'ssh')
}

function clip(value: string, maxLength: number): string {
  const normalized = value.replace(/\s+/g, ' ').trim()
  return normalized.length <= maxLength
    ? normalized
    : `${sliceAtGraphemeCodeUnitLimit(normalized, maxLength - 1)}…`
}

export function mapPushAgentState(
  source: string,
  state: string | undefined
): MobilePushAgentState | null | undefined {
  if (source !== 'agent-task-complete') {
    return null
  }
  if (state === 'blocked' || state === 'waiting' || state === 'needs-input') {
    return 'needs-input'
  }
  return state === undefined || state === 'done' || state === 'finished' ? 'finished' : undefined
}

export function isAgentNeedsInputAlert(source: string | undefined, agentState: string | undefined) {
  return source === 'agent-task-complete' && mapPushAgentState(source, agentState) === 'needs-input'
}

/** Drops finished-agent alerts only; bells and the push test follow the desktop's own settings. */
export function allowsMobilePushAlertKind(
  filter: MobilePushFilter,
  source: string | undefined,
  agentState: string | undefined
): boolean {
  return (
    !filter.onlyWhenAgentNeedsInput ||
    source !== 'agent-task-complete' ||
    isAgentNeedsInputAlert(source, agentState)
  )
}

export function allowsMobilePushDelivery(
  filter: MobilePushFilter,
  event: AlertEvent,
  options?: { isRemoteHost?: boolean }
): boolean {
  if (filter.excludeRemoteHosts) {
    const isRemoteHost =
      options?.isRemoteHost ??
      isRemoteNotificationExecutionHost(event.executionHost, event.workspaceExecutionHostId)
    if (isRemoteHost) {
      return false
    }
  }
  return (
    event.type === 'notification' &&
    event.desktopAllowed !== false &&
    (!filter.onlyWhenDesktopAway || event.desktopAway !== false) &&
    allowsMobilePushAlertKind(filter, event.source, event.agentState)
  )
}

export function mobilePushAlertContent(event: AlertEvent) {
  const source = MOBILE_PUSH_SOURCES.find((candidate) => candidate === event.source)
  if (
    !source ||
    event.notificationSeq === undefined ||
    event.notificationEpoch === undefined ||
    typeof event.title !== 'string' ||
    typeof event.body !== 'string'
  ) {
    return null
  }
  const agentState = mapPushAgentState(source, event.agentState)
  return agentState === undefined
    ? null
    : {
        source,
        agentState,
        notificationSeq: event.notificationSeq,
        notificationEpoch: event.notificationEpoch,
        title: clip(event.title, 80),
        body: clip(event.body, 180)
      }
}
