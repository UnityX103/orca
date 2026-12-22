import { parseExecutionHostId } from '../../../shared/execution-host/execution-host'
import { allowsMobilePushDelivery } from '../../../shared/notifications/mobile-push-alert'
import { isAgentSessionQuestionAttentionKey } from '../../../shared/agent-session/view/agent-session-attention'
import {
  redactedMobilePushNotificationId,
  type MobilePushDeliveryMode
} from './mobile-push-delivery-policy'
import type {
  MobileNotificationDispatchEvent,
  MobileNotificationEvent
} from './notifications/runtime-mobile-notification-controller'
import type { PushSendNotification } from './push-gateway-client'
import type { PushTarget } from './push-target-registry'

export type PushDevicePolicyChecks = {
  isOwnWslHost?: (environmentId: string) => Promise<boolean>
  allowsDeviceEvent?: (deviceId: string, event: MobileNotificationDispatchEvent) => boolean
  excludesRemoteHostsForDevice?: (deviceId: string) => boolean
}

export type ResolvedPushHostState = {
  isRemoteHost: boolean
  resolvedWsl: boolean
  runtimeEnvironmentId?: string
}

export function deviceExcludesRemoteHosts(
  target: PushTarget,
  excludesRemoteHostsForDevice?: (deviceId: string) => boolean
): boolean {
  return (
    target.registration.filter.excludeRemoteHosts === true ||
    excludesRemoteHostsForDevice?.(target.deviceId) === true
  )
}

export function canDeliverPushToDevice(
  target: PushTarget,
  event: MobileNotificationDispatchEvent,
  isRemoteHost: boolean,
  checks: Pick<PushDevicePolicyChecks, 'allowsDeviceEvent' | 'excludesRemoteHostsForDevice'>
): boolean {
  const effectiveExclude = deviceExcludesRemoteHosts(target, checks.excludesRemoteHostsForDevice)
  const filter =
    effectiveExclude && !target.registration.filter.excludeRemoteHosts
      ? { ...target.registration.filter, excludeRemoteHosts: true as const }
      : target.registration.filter
  return (
    allowsMobilePushDelivery(filter, event, { isRemoteHost }) &&
    (checks.allowsDeviceEvent?.(target.deviceId, event) ?? true)
  )
}

export function classifyNotificationHost(
  event: MobileNotificationDispatchEvent
): ResolvedPushHostState {
  const parsed = parseExecutionHostId(event.executionHost ?? event.workspaceExecutionHostId ?? '')
  if (!parsed || parsed.kind === 'local') {
    return { isRemoteHost: false, resolvedWsl: true }
  }
  if (parsed.kind === 'ssh') {
    return { isRemoteHost: true, resolvedWsl: true }
  }
  return {
    isRemoteHost: true,
    resolvedWsl: false,
    runtimeEnvironmentId: parsed.environmentId
  }
}

export function buildDismissPushNotification(
  event: Extract<MobileNotificationEvent, { type: 'dismiss' }>,
  deliveryMode: MobilePushDeliveryMode
): PushSendNotification | null {
  const target = event.dismissedDelivery ?? event
  if (target.notificationSeq === undefined || !target.notificationEpoch) {
    return null
  }
  return {
    kind: 'dismiss',
    expiresAt: Date.now() + 300_000,
    notificationId:
      deliveryMode === 'redacted' || isAgentSessionQuestionAttentionKey(target.notificationId)
        ? redactedMobilePushNotificationId(target.notificationId)
        : target.notificationId,
    notificationSeq: target.notificationSeq,
    notificationEpoch: target.notificationEpoch,
    source: 'agent-task-complete',
    agentState: null,
    title: 'Orca',
    body: '',
    sound: false
  }
}

export function needsAsyncWslHostLookup(
  hostState: ResolvedPushHostState,
  targets: readonly PushTarget[],
  checks: Pick<PushDevicePolicyChecks, 'isOwnWslHost' | 'excludesRemoteHostsForDevice'>
): boolean {
  return (
    !hostState.resolvedWsl &&
    Boolean(hostState.runtimeEnvironmentId) &&
    Boolean(checks.isOwnWslHost) &&
    targets.some((target) => deviceExcludesRemoteHosts(target, checks.excludesRemoteHostsForDevice))
  )
}

export async function resolvePushHostStateForTargets(
  hostState: ResolvedPushHostState,
  targets: readonly PushTarget[],
  checks: Pick<PushDevicePolicyChecks, 'isOwnWslHost' | 'excludesRemoteHostsForDevice'>
): Promise<ResolvedPushHostState> {
  if (!needsAsyncWslHostLookup(hostState, targets, checks)) {
    return hostState
  }
  const ownsWsl = await checks.isOwnWslHost!(hostState.runtimeEnvironmentId!).catch(() => false)
  return {
    ...hostState,
    isRemoteHost: !ownsWsl,
    resolvedWsl: true
  }
}
