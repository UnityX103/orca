import { isDeviceExcludingRemoteHosts } from '../../../shared/remote-runtime/pairing/device-access-policy'
import type { OrcaRuntimeService } from '../orca-runtime'
import { createDeviceNotificationAllowance } from '../rpc/device-visibility/device-visibility-scope'
import type { DeviceRegistry } from '../rpc/server/pairing/device-registry'
import type { OrcaRuntimeRpcServer } from '../rpc/server/runtime-rpc'
import type { MobilePushDeliveryMode } from './mobile-push-delivery-policy'
import { PushBadgeSync } from './push-badge-sync'
import type { ExecutionHostPushCoverage } from './push-burst-slots'
import { PushDispatcher } from './push-dispatcher'
import type { PushGatewayClient } from './push-gateway-client'

export function createDesktopPushComponents(args: {
  runtime: OrcaRuntimeService
  runtimeRpc: OrcaRuntimeRpcServer
  registry: DeviceRegistry
  client: PushGatewayClient
  deliveryMode: MobilePushDeliveryMode
  coverage?: ExecutionHostPushCoverage
}): { badgeSync: PushBadgeSync; dispatcher: PushDispatcher } {
  const { runtime, runtimeRpc, registry, client, deliveryMode, coverage } = args
  const excludesRemoteHostsForDevice = (deviceId: string): boolean =>
    isDeviceExcludingRemoteHosts(registry.getEffectiveAccessPolicy(deviceId))
  const badgeSync = new PushBadgeSync({
    client,
    registry,
    runtime,
    excludesRemoteHostsForDevice
  })
  const dispatcher = new PushDispatcher({
    client,
    registry,
    deliveryMode,
    coverage,
    isOwnWslHost: (id) => runtimeRpc.isOwnWslRelayHost?.(id) ?? Promise.resolve(false),
    onRegistrationsDropped: () => badgeSync.noteRegistrationsChanged(),
    allowsDeviceEvent: createDeviceNotificationAllowance(
      (id) => registry.getEffectiveAccessPolicy(id),
      runtime
    ),
    excludesRemoteHostsForDevice
  })
  return { badgeSync, dispatcher }
}
