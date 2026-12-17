import type { WebSocket } from 'ws'
import { isDeviceExcludingRemoteHosts } from '../../../../shared/remote-runtime/pairing/device-access-policy'
import type { MobileRelayHostCatalog } from '../../mobile-desktop-relay/mobile-relay-host-catalog'
import type { DeviceSelfRpcContext } from '../core'
import { wrapMobileRelayHostsForDevice } from '../device-visibility/device-remote-host-policy'
import type { RpcDispatchStreamingOptions } from '../dispatch/dispatcher-stream-options'
import type { AuthenticatedMobileSocket, MobileSocketWiring } from '../mobile/mobile-socket-wiring'
import type { DeclaredDesktopClients } from './pairing/declared-desktop-clients'
import { delegatedDevicesContext } from './pairing/delegated-devices-context'
import type { DeviceEntry } from './pairing/device-entry'
import type { DeviceRegistry } from './pairing/device-registry'
import { registerSocketDeviceKey } from './runtime-rpc-device-key-registration'
import { exchangeSocketPairingTicket } from './runtime-rpc-pairing-ticket-exchange'
import { effectiveStagedReplyCapabilities } from './runtime-rpc-staged-replies'
import type { DelegatedPhone } from '../../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'

export type PairedDeviceContext = Pick<
  RpcDispatchStreamingOptions,
  | 'updateClientCapabilities'
  | 'deviceSelf'
  | 'mobileRelayHosts'
  | 'peerDesktops'
  | 'delegatedMobileDevices'
  | 'delegatedPhoneServerOffers'
  | 'pairedDesktopMobileOffers'
  | 'pairingDirectEndpoints'
>

export function buildPairedDeviceContext(args: {
  device: DeviceEntry
  authenticatedSocket: AuthenticatedMobileSocket | undefined
  ws: WebSocket | undefined
  deviceRegistry: DeviceRegistry | null
  mobileRelayHostCatalog: MobileRelayHostCatalog | null
  mobileSocketWiring: MobileSocketWiring | null
  declaredDesktopClients: DeclaredDesktopClients
  readPairingDirectEndpoints: () => Promise<string[]>
  isOwnWslRelayHost: (id: string) => Promise<boolean>
  announcePairedDevicesChanged: () => void
  desktopAccountSelf: (
    device: Pick<DeviceEntry, 'deviceId' | 'scope'>,
    connectionId: string
  ) => Pick<DeviceSelfRpcContext, 'declareOrcaAccount' | 'orcaAccount' | 'clientInstanceId'>
  syncDelegatedMobileDevices: (
    parentDeviceId: string,
    phones: readonly DelegatedPhone[],
    caller: { connectionId?: string; clientInstanceId?: string }
  ) => ReturnType<NonNullable<RpcDispatchStreamingOptions['delegatedMobileDevices']>['sync']>
  delegatedPhoneServerOffers: RpcDispatchStreamingOptions['delegatedPhoneServerOffers']
  pairedDesktopMobileOffers: RpcDispatchStreamingOptions['pairedDesktopMobileOffers']
}): PairedDeviceContext {
  const {
    device,
    authenticatedSocket,
    ws,
    deviceRegistry,
    mobileRelayHostCatalog,
    mobileSocketWiring,
    declaredDesktopClients,
    readPairingDirectEndpoints,
    isOwnWslRelayHost,
    announcePairedDevicesChanged,
    desktopAccountSelf,
    syncDelegatedMobileDevices,
    delegatedPhoneServerOffers,
    pairedDesktopMobileOffers
  } = args
  return {
    updateClientCapabilities:
      authenticatedSocket && device.scope === 'mobile'
        ? (next) => {
            authenticatedSocket.clientCapabilities =
              effectiveStagedReplyCapabilities(next, device.parentDeviceId !== undefined) ?? next
          }
        : undefined,
    deviceSelf:
      authenticatedSocket && deviceRegistry
        ? {
            registerDeviceKey: (params) =>
              registerSocketDeviceKey(
                deviceRegistry,
                authenticatedSocket,
                params,
                announcePairedDevicesChanged
              ),
            exchangePairingTicket: (params) =>
              exchangeSocketPairingTicket(deviceRegistry, authenticatedSocket, params),
            ...desktopAccountSelf(device, authenticatedSocket.connectionId)
          }
        : undefined,
    pairingDirectEndpoints:
      authenticatedSocket && device.scope === 'mobile' ? readPairingDirectEndpoints : undefined,
    mobileRelayHosts: mobileRelayHostCatalog
      ? isDeviceExcludingRemoteHosts(deviceRegistry?.getEffectiveAccessPolicy(device.deviceId))
        ? wrapMobileRelayHostsForDevice(mobileRelayHostCatalog, isOwnWslRelayHost)
        : mobileRelayHostCatalog
      : undefined,
    peerDesktops:
      device.scope === 'runtime' && authenticatedSocket
        ? {
            list: (clientInstanceId) =>
              declaredDesktopClients.peers(
                { connectionId: authenticatedSocket.connectionId, clientInstanceId },
                (deviceId) => deviceRegistry?.getDevice(deviceId) ?? null
              ),
            declare: (clientInstanceId) =>
              declaredDesktopClients.declare(
                authenticatedSocket.connectionId,
                device.deviceId,
                clientInstanceId
              )
          }
        : undefined,
    delegatedMobileDevices: delegatedDevicesContext(device, authenticatedSocket, (phones, id) =>
      syncDelegatedMobileDevices(device.deviceId, phones, {
        connectionId: ws ? mobileSocketWiring?.getConnectionId(ws) : undefined,
        clientInstanceId: id
      })
    ),
    delegatedPhoneServerOffers,
    pairedDesktopMobileOffers
  }
}
