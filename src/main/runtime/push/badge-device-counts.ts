import type { MobilePushRegistration } from '../../../shared/notifications/mobile-push-contract'
import type { PushGatewayClient } from './push-gateway-client'
import { deliverBadgeBatches } from './push-badge-delivery'
import type { PushDispatcherRegistry } from './push-target-registry'

type BadgeTarget = { deviceId: string; registration: MobilePushRegistration }

export async function deliverDeviceScopedBadgeCounts(args: {
  client: Pick<PushGatewayClient, 'send'>
  registry: PushDispatcherRegistry
  accepted: Map<string, number>
  reregistered: ReadonlySet<string>
  live: readonly BadgeTarget[]
  count: number
  localOnlyCount: number
  excludesRemoteHostsForDevice?: (deviceId: string) => boolean
  epoch: string
  nextSeq: () => number
}): Promise<{ outcome: 'ok' | 'retry' | 'refused'; sentAny: boolean }> {
  const byCount = new Map<number, BadgeTarget[]>()
  for (const target of args.live) {
    const excludeRemote =
      target.registration.filter.excludeRemoteHosts === true ||
      args.excludesRemoteHostsForDevice?.(target.deviceId) === true
    const targetCount = excludeRemote ? args.localOnlyCount : args.count
    if (args.accepted.get(target.registration.registrationId) === targetCount) {
      continue
    }
    const bucket = byCount.get(targetCount)
    if (bucket) {
      bucket.push(target)
    } else {
      byCount.set(targetCount, [target])
    }
  }
  if (byCount.size === 0) {
    return { outcome: 'ok', sentAny: false }
  }
  let retry = false
  for (const [bucketCount, stale] of byCount) {
    const outcome = await deliverBadgeBatches({
      client: args.client,
      registry: args.registry,
      accepted: args.accepted,
      reregistered: args.reregistered,
      stale,
      count: bucketCount,
      epoch: args.epoch,
      nextSeq: args.nextSeq
    })
    if (outcome === 'refused') {
      return { outcome: 'refused', sentAny: true }
    }
    if (outcome === 'retry') {
      retry = true
    }
  }
  return { outcome: retry ? 'retry' : 'ok', sentAny: true }
}
