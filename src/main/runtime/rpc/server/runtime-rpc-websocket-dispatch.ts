import type { WebSocket } from 'ws'
import {
  botShareCallerScopeOf,
  botSharePrincipalOf,
  callerScopeOf,
  devicePrincipalOf
} from './pairing/device-principal'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import type { RpcContext, RpcRequest } from '../core'
import type { DeviceEntry } from './pairing/device-entry'
import type { WebSocketTransport } from '../transports/websocket/ws-transport'
import { RuntimeRpcDeviceDispatch } from './runtime-rpc-device-dispatch'
import type { RpcBinarySender } from '../transports/rpc-binary-sender'
import { isDeviceExcludingRemoteHosts } from '../../../../shared/remote-runtime/pairing/device-access-policy'
import { MOBILE_RPC_METHOD_ALLOWLIST } from './runtime-rpc-mobile-method-allowlist'
import {
  relayRuntimeClientCall,
  runtimeClientRelayCapabilities
} from './runtime-client-relay-dispatch'
import {
  isExcludedExecutionHostTarget,
  relayOrAdmitMobileRequest,
  resolveMobileTrackerRequest
} from './runtime-rpc-mobile-relay-dispatch'
import {
  routeOwnerDeviceViewRequest,
  routePeerViewRequest
} from '../../../bots/team-share/teammate-peer-view-request'

export class RuntimeRpcWebSocketDispatch extends RuntimeRpcDeviceDispatch {
  // Why: WebSocket dispatch is streaming (multiple responses) and auths via per-device tokens, not the shared token.
  protected async handleWebSocketMessage(
    rawMessage: string,
    reply: (response: string, method?: string) => void,
    sendBinary: RpcBinarySender,
    wsTransport?: WebSocketTransport,
    ws?: WebSocket,
    authenticatedDeviceToken?: string | null,
    authenticatedSocket?: AuthenticatedMobileSocket
  ): Promise<void> {
    let request: RpcRequest
    try {
      request = JSON.parse(rawMessage) as RpcRequest
    } catch {
      reply(JSON.stringify(this.buildError('unknown', 'bad_request', 'Invalid JSON request')))
      return
    }

    if (typeof request.id !== 'string' || request.id.length === 0) {
      reply(JSON.stringify(this.buildError('unknown', 'bad_request', 'Missing request id')))
      return
    }
    if (typeof request.method !== 'string' || request.method.length === 0) {
      reply(JSON.stringify(this.buildError(request.id, 'bad_request', 'Missing RPC method')))
      return
    }

    const requestToken =
      typeof (request as Record<string, unknown>).deviceToken === 'string'
        ? ((request as Record<string, unknown>).deviceToken as string)
        : null
    // Why: a keyed socket proved no token, so any request token is a mismatch.
    const boundToken = authenticatedSocket
      ? (authenticatedSocket.device.deviceToken ?? null)
      : authenticatedDeviceToken
    if (requestToken && (authenticatedSocket || boundToken) && requestToken !== boundToken) {
      reply(JSON.stringify(this.buildError(request.id, 'unauthorized', 'Device token mismatch')))
      return
    }
    const share = authenticatedSocket?.device.botShare
    if (authenticatedSocket && share) {
      // A share socket is checked against its own store only, and gets none of a pairing's powers.
      const shareDevice = this.botShareDevices?.resolveAuthenticatedPrincipal(
        authenticatedSocket.device.deviceId,
        share
      )
      if (!shareDevice) {
        reply(JSON.stringify(this.buildError(request.id, 'unauthorized', 'Invalid device')))
        return
      }
      const callerScope = botShareCallerScopeOf(shareDevice, authenticatedSocket.clientCapabilities)
      const route = routePeerViewRequest(
        request,
        {
          scope: callerScope,
          deviceId: shareDevice.deviceId,
          view: authenticatedSocket.device.teammateView
        },
        this.runtime.bots.list()
      )
      if (route.kind === 'refused') {
        reply(JSON.stringify(this.buildError(request.id, 'forbidden', 'unknown_tab_list_person')))
        return
      }
      if (route.kind === 'quiet') {
        return
      }
      const viewed = route.kind === 'view' ? route : null
      const deviceId = viewed?.deviceId ?? shareDevice.deviceId
      const admitted = this.stagedReplies.admit(
        viewed?.request ?? request,
        rawMessage,
        deviceId,
        reply
      )
      if (!admitted) {
        return
      }
      await this.dispatchForDevice(admitted.request, reply, sendBinary, ws, authenticatedSocket, {
        deviceId,
        parentDeviceId: shareDevice.parentDeviceId,
        scope: shareDevice.scope,
        principal: botSharePrincipalOf(shareDevice),
        callerScope: viewed?.callerScope ?? callerScope,
        stager: admitted.stager,
        ...(viewed ? { view: viewed.view } : {})
      })
      return
    }
    // E2EE already proves channel identity; request fields cannot substitute credentials.
    const token = boundToken ?? requestToken
    if (!token && !authenticatedSocket) {
      reply(JSON.stringify(this.buildError(request.id, 'unauthorized', 'Missing device token')))
      return
    }
    // Recheck device/credential revision per request so revocation refuses immediately, before socket close.
    const device = authenticatedSocket
      ? this.deviceRegistry?.resolveAuthenticatedPrincipal(authenticatedSocket.device)
      : this.deviceRegistry?.validateToken(token ?? '')
    if (!device) {
      reply(JSON.stringify(this.buildError(request.id, 'unauthorized', 'Invalid device token')))
      return
    }
    const principal = devicePrincipalOf(device, token ?? authenticatedSocket?.device.deviceToken)
    // The owner's own device naming a teammate's workspace acts there as his window's view does.
    const route = routeOwnerDeviceViewRequest(
      request,
      { deviceId: device.deviceId, view: authenticatedSocket?.device.teammateView },
      this.runtime.bots.list()
    )
    if (route.kind === 'refused') {
      reply(JSON.stringify(this.buildError(request.id, 'forbidden', 'unknown_tab_list_person')))
      return
    }
    if (route.kind === 'quiet') {
      return
    }
    const viewed = route.kind === 'view' ? route : null
    // Part reads are answered here; `rpc.callInParts` continues as the wrapped request with `raw` as its text.
    const admitted = this.stagedReplies.admit(
      viewed?.request ?? request,
      rawMessage,
      viewed?.deviceId ?? device.deviceId,
      reply
    )
    if (!admitted) {
      return
    }
    if (viewed) {
      await this.dispatchForDevice(admitted.request, reply, sendBinary, ws, authenticatedSocket, {
        deviceId: viewed.deviceId,
        parentDeviceId: device.parentDeviceId,
        scope: device.scope,
        principal,
        callerScope: viewed.callerScope,
        view: viewed.view,
        stager: admitted.stager
      })
      return
    }
    request = admitted.request
    const raw = admitted.rawMessage
    // Use authenticated scope for dispatcher permissions, never request scope.
    const transport = authenticatedSocket?.transport
    const callerScope = callerScopeOf(
      device,
      transport?.transport === 'direct' && transport.hasUpgradeOrigin === true
    )

    const excludeRemoteHosts = isDeviceExcludingRemoteHosts(
      this.deviceRegistry?.getEffectiveAccessPolicy(device.deviceId)
    )
    const relayDeps = {
      runtime: this.runtime,
      mobileDesktopRelay: this.mobileDesktopRelay,
      mobileRelayHostCatalog: this.mobileRelayHostCatalog,
      isOwnWslRelayHost: (id: string) => this.isOwnWslRelayHost(id),
      buildError: (id: string, code: string, message: string) => this.buildError(id, code, message)
    }
    // Relay bypasses local dispatcher checks; admit only mobile-allowlisted methods.
    if (device.scope === 'mobile' && MOBILE_RPC_METHOD_ALLOWLIST.has(request.method)) {
      // Forward desktop-negotiated capabilities to phone server sockets.
      if (authenticatedSocket && request.method === 'runtime.clientCapabilities.update') {
        this.mobileDesktopRelay?.forwardClientCapabilities(authenticatedSocket.connectionId, raw)
      }
      const trackerResolved = await resolveMobileTrackerRequest(relayDeps, {
        request,
        authenticatedSocket,
        parentDeviceId: device.parentDeviceId,
        excludeRemoteHosts,
        reply
      })
      if (!trackerResolved) {
        return
      }
      const localRequest = await relayOrAdmitMobileRequest(relayDeps, {
        request: trackerResolved,
        rawMessage: raw,
        reply,
        sendBinary,
        socket: authenticatedSocket,
        excludeRemoteHosts
      })
      if (!localRequest) {
        return
      }
      request = localRequest
    } else if (device.scope === 'runtime' && request.executionHost !== undefined) {
      if (
        excludeRemoteHosts &&
        (await isExcludedExecutionHostTarget(request.executionHost, relayDeps.isOwnWslRelayHost))
      ) {
        reply(
          JSON.stringify(
            this.buildError(request.id, 'forbidden', 'Remote hosts are excluded for this device.')
          )
        )
        return
      }
      const runHere = await relayRuntimeClientCall(
        {
          relay: this.mobileDesktopRelay,
          clients: this.relayedRuntimeClients,
          methodPolicy: (method) => this.dispatcher.ensureMethodLoaded(method).catch(() => null),
          buildError: (id, code, message) => this.buildError(id, code, message)
        },
        { request, raw, reply, sendBinary, device, callerScope, authenticatedSocket }
      )
      if (!runHere) {
        return
      }
      request = runHere
    }

    // Why: bind the device to this socket so ws.on('close') knows which client disconnected.
    if (wsTransport && ws) {
      wsTransport.setClientId(ws, principal.deviceId)
    }
    await this.dispatchForDevice(
      request,
      reply,
      sendBinary,
      ws,
      authenticatedSocket,
      {
        deviceId: device.deviceId,
        parentDeviceId: device.parentDeviceId,
        scope: device.scope,
        principal,
        callerScope,
        stager: admitted.stager,
        connectionCapabilities: runtimeClientRelayCapabilities(
          device,
          authenticatedSocket,
          this.mobileDesktopRelay
        )
      },
      this.pairedDeviceContext(device, authenticatedSocket, ws)
    )
  }

  // Pairing lives above this class in the server chain; RuntimeRpcMobilePairing provides it.
  protected delegatedPhoneServerOffers(
    _device: DeviceEntry
  ): RpcContext['delegatedPhoneServerOffers'] {
    return undefined
  }
}
