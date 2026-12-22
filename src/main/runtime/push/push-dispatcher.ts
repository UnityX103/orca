// Send background push after socket fan-out without making sockets wait or fail on gateway results.
import { mobilePushAlertContent } from '../../../shared/notifications/mobile-push-alert'
import type {
  MobileNotificationDispatchEvent,
  MobileNotificationEvent
} from './notifications/runtime-mobile-notification-controller'
import { isAgentSessionQuestionAttentionKey } from '../../../shared/agent-session/view/agent-session-attention'
import {
  PushBurstSlots,
  pushBurstHolder,
  pushBurstSubject,
  type ExecutionHostPushCoverage
} from './push-burst-slots'
import type { PushGatewayClient, PushSendNotification } from './push-gateway-client'
import { PushOutcomeCounters } from './push-outcome-counters'
import {
  NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS,
  type NotificationPushCoverageRequest
} from '../../../shared/rpc-contract/notifications/notifications-params'
import {
  buildMobilePushNotificationPayload,
  type MobilePushDeliveryMode
} from './mobile-push-delivery-policy'
import {
  dropDeadPushRegistrations,
  livePushTargets,
  type PushDispatcherRegistry,
  type PushTarget
} from './push-target-registry'
import {
  buildDismissPushNotification,
  canDeliverPushToDevice,
  classifyNotificationHost,
  needsAsyncWslHostLookup,
  resolvePushHostStateForTargets,
  type ResolvedPushHostState
} from './push-dispatch-policy'

export {
  dropDeadPushRegistrations,
  livePushTargets,
  type PushDispatcherRegistry
} from './push-target-registry'

const PUSH_RETRY_DELAY_MS = 2_000
// Split requests at the gateway's per-send limit so extra paired phones still receive notifications.
export const MAX_REGISTRATIONS_PER_SEND = 20

export type PushDispatcherOptions = {
  client: Pick<PushGatewayClient, 'send'>
  registry: PushDispatcherRegistry
  deliveryMode?: MobilePushDeliveryMode
  /** Test seam: lets a suite drive the single retry without real time. */
  scheduleRetry?: (run: () => void, delayMs: number) => void
  coverage?: ExecutionHostPushCoverage
  /** Identifies this desktop's own local WSL hosts so excludeRemoteHosts preserves their pushes. */
  isOwnWslHost?: (environmentId: string) => Promise<boolean>
  onRegistrationsDropped?: () => void
  /** Optional per-device visibility and notification filter evaluated before gateway delivery. */
  allowsDeviceEvent?: (deviceId: string, event: MobileNotificationDispatchEvent) => boolean
  /** Desktop-side per-device excludeRemoteHosts policy (protects older store mobile apps too). */
  excludesRemoteHostsForDevice?: (deviceId: string) => boolean
}

export type PushCoverageRequest = NotificationPushCoverageRequest

const NO_COVERAGE: ReadonlySet<string> = new Set()
const NOTHING_QUEUED: ReadonlySet<string> = new Set()
const LOCAL_HOST_STATE: ResolvedPushHostState = { isRemoteHost: false, resolvedWsl: true }

export class PushDispatcher {
  private readonly slots = new PushBurstSlots()
  private readonly outcomes = new PushOutcomeCounters()
  private stopped = false
  private readonly client: Pick<PushGatewayClient, 'send'>
  private readonly registry: PushDispatcherRegistry
  private readonly deliveryMode: MobilePushDeliveryMode
  private readonly scheduleRetry: (run: () => void, delayMs: number) => void
  private readonly options: PushDispatcherOptions

  constructor(options: PushDispatcherOptions) {
    this.options = options
    this.client = options.client
    this.registry = options.registry
    this.deliveryMode = options.deliveryMode ?? 'full'
    this.scheduleRetry =
      options.scheduleRetry ??
      ((run, delayMs) => {
        // Why: a pending push retry must never hold the app open at quit.
        setTimeout(run, delayMs).unref?.()
      })
  }

  start(): void {
    this.stopped = false
  }

  stop(): void {
    this.stopped = true
    this.outcomes.flush()
  }

  enqueue(event: MobileNotificationEvent): void {
    if (this.stopped || this.deliveryMode === 'disabled') {
      return
    }
    if (event.type !== 'notification') {
      this.send(event, NO_COVERAGE, LOCAL_HOST_STATE)
      return
    }
    const classified = classifyNotificationHost(event)
    const targets = livePushTargets(this.registry.listDevices(), Date.now())
    if (!needsAsyncWslHostLookup(classified, targets, this.options)) {
      this.dispatchNotification(event, classified)
      return
    }
    void resolvePushHostStateForTargets(classified, targets, this.options).then((hostState) => {
      if (!this.stopped) {
        this.dispatchNotification(event, hostState)
      }
    })
  }

  private dispatchNotification(
    event: MobileNotificationDispatchEvent,
    hostState: ResolvedPushHostState
  ): void {
    const executionHost = event.executionHost
    const tokenDigests = executionHost
      ? livePushTargets(this.registry.listDevices(), Date.now()).flatMap((target) =>
          target.registration.tokenDigest &&
          canDeliverPushToDevice(target, event, hostState.isRemoteHost, this.options)
            ? [target.registration.tokenDigest]
            : []
        )
      : []
    if (!this.options.coverage || !executionHost || !tokenDigests.length) {
      this.send(event, NO_COVERAGE, hostState)
      return
    }
    // A mirrored session's own host may already have pushed the phones it has; this copy is for the rest.
    void this.options.coverage
      .ask(executionHost, {
        // Phones past the cap are not asked about, so they keep this desktop's copy.
        tokenDigests: tokenDigests.slice(0, NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS),
        subject: pushBurstSubject(event)
      })
      .catch((error: unknown) => {
        console.warn('[push] Could not ask the execution host which phones it pushes:', error)
        return NO_COVERAGE
      })
      .then((covered) => {
        if (!this.stopped) {
          this.send(event, covered, hostState)
        }
      })
  }

  /** Of these phones, the ones a push the gateway took already holds the subject's slot for. */
  async coveredTokenDigests(request: PushCoverageRequest): Promise<string[]> {
    return !this.stopped && this.deliveryMode !== 'disabled'
      ? this.slots.coveredDigests(this.registry.listDevices(), request, Date.now())
      : []
  }

  private send(
    event: MobileNotificationEvent,
    covered: ReadonlySet<string>,
    hostState: ResolvedPushHostState
  ): void {
    try {
      const plan = this.planSend(event, covered, hostState.isRemoteHost)
      if (!plan) {
        return
      }
      for (const sound of [true, false]) {
        const targets = plan.targets.filter(
          (target) => (target.registration.filter.sound !== false) === sound
        )
        for (let start = 0; start < targets.length; start += MAX_REGISTRATIONS_PER_SEND) {
          const batch = targets.slice(start, start + MAX_REGISTRATIONS_PER_SEND)
          const payload = sound ? plan.notification : { ...plan.notification, sound: false }
          const queued = this.deliver(batch, payload, 0, { event, hostState })
          for (const { slot, registration } of batch) {
            if (slot) {
              this.slots.recordDelivery(
                slot,
                queued.then((ids) =>
                  ids.has(registration.registrationId) ? registration.tokenDigest : undefined
                )
              )
            }
          }
        }
      }
    } catch (error) {
      console.warn('[push] Failed to prepare a push notification:', error)
    }
  }

  private planSend(
    event: MobileNotificationEvent,
    covered: ReadonlySet<string>,
    isRemoteHost: boolean
  ): { targets: PushTarget[]; notification: PushSendNotification } | null {
    if (event.type === 'dismiss') {
      const notification = buildDismissPushNotification(event, this.deliveryMode)
      return notification
        ? { targets: livePushTargets(this.registry.listDevices(), Date.now()), notification }
        : null
    }
    const content = mobilePushAlertContent(event)
    if (!content) {
      return null
    }
    const targets = livePushTargets(this.registry.listDevices(), Date.now()).flatMap((target) => {
      const { deviceId, registration } = target
      if (
        !canDeliverPushToDevice(target, event, isRemoteHost, this.options) ||
        (registration.tokenDigest !== undefined && covered.has(registration.tokenDigest))
      ) {
        return []
      }
      if (event.emittedAt === undefined) {
        return [target]
      }
      const holder = pushBurstHolder(deviceId, registration.tokenDigest)
      const slot = this.slots.reserve(holder, pushBurstSubject(event), event.emittedAt)
      return slot ? [{ ...target, slot }] : []
    })
    if (targets.length === 0) {
      return null
    }
    return {
      targets,
      // Question previews cannot be recalled while gateway delivery is disabled.
      notification: buildMobilePushNotificationPayload(
        isAgentSessionQuestionAttentionKey(event.notificationId) ? 'redacted' : this.deliveryMode,
        event,
        content
      )
    }
  }

  private async deliver(
    targets: readonly PushTarget[],
    notification: PushSendNotification,
    attempt: number,
    context: { event: MobileNotificationEvent; hostState: ResolvedPushHostState }
  ): Promise<ReadonlySet<string>> {
    if (this.stopped) {
      return NOTHING_QUEUED
    }
    const liveDevices = this.registry.listDevices()
    let currentTargets = targets.filter((target) =>
      liveDevices.some(
        (device) =>
          device.deviceId === target.deviceId &&
          device.pushRegistration === target.registration &&
          target.registration.expiresAt > Date.now()
      )
    )
    let nextHostState = context.hostState
    if (context.event.type === 'notification' && currentTargets.length > 0) {
      if (needsAsyncWslHostLookup(context.hostState, currentTargets, this.options)) {
        nextHostState = await resolvePushHostStateForTargets(
          context.hostState,
          currentTargets,
          this.options
        )
        if (this.stopped) {
          return NOTHING_QUEUED
        }
      }
      const notifEvent = context.event
      currentTargets = currentTargets.filter((target) =>
        canDeliverPushToDevice(target, notifEvent, nextHostState.isRemoteHost, this.options)
      )
    }
    if (!currentTargets.length) {
      return NOTHING_QUEUED
    }
    try {
      const result = await this.client.send({
        registrationIds: currentTargets.map((target) => target.registration.registrationId),
        notification
      })
      if (this.stopped) {
        return NOTHING_QUEUED
      }
      if (result.ok) {
        for (const { status } of result.results) {
          if (status === 'error' || status === 'rate_limited') {
            this.outcomes.record(status)
          }
        }
        if (dropDeadPushRegistrations(this.registry, currentTargets, result.results)) {
          this.options.onRegistrationsDropped?.()
        }
        return new Set(
          result.results.filter((e) => e.status === 'queued').map((e) => e.registrationId)
        )
      }
      this.outcomes.record(result.reason)
      // Retry transport misses once; re-evaluate device policy before the retry delivers.
      if (attempt === 0 && result.reason === 'unreachable') {
        return await new Promise((resolve) =>
          this.scheduleRetry(
            () =>
              resolve(
                this.deliver(currentTargets, notification, attempt + 1, {
                  event: context.event,
                  hostState: nextHostState
                })
              ),
            PUSH_RETRY_DELAY_MS
          )
        )
      }
    } catch (error) {
      console.warn('[push] Push send failed:', error)
    }
    return NOTHING_QUEUED
  }
}
