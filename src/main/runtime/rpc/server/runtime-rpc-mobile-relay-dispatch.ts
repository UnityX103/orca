import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { WorktreeRemove } from '../../../../shared/rpc-contract/workspaces/worktree-params'
import { readTerminalStreamFrameId } from '../../../../shared/terminal/stream/terminal-stream-protocol'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { MobileDesktopRelay } from '../../mobile-desktop-relay/mobile-desktop-relay'
import type { MobileRelayHostCatalog } from '../../mobile-desktop-relay/mobile-relay-host-catalog'
import type { RuntimeHostPart } from '../../construction/runtime-host-part'
import type { RuntimeWorkspacesPart } from '../../workspaces/runtime-workspaces-part'
import type { RpcRequest, RpcResponse } from '../core'
import {
  isExcludedRemoteHostId,
  type OwnWslHostLookup
} from '../device-visibility/device-remote-host-index'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import type { RpcBinarySender } from '../transports/rpc-binary-sender'
import { MOBILE_RPC_METHOD_ROUTES } from './runtime-rpc-mobile-method-routing'
import {
  isTrackerAccountSetupMethod,
  isUntaggedTrackerCall,
  withDefaultScopeServer
} from './runtime-rpc-mobile-tracker-methods'
import { translateRelayedMobileVirtualFileRequest } from './runtime-rpc-mobile-relay-virtual-file'

export type MobileRelayDispatchRuntime = {
  parts?: {
    host?: Pick<RuntimeHostPart, 'getClientDefaultScopeHost'>
    workspaces?: Pick<RuntimeWorkspacesPart, 'ownsRecipeWorkspaceRemoval'>
  }
  getClientDefaultScopeHost?: () => ExecutionHostId
  ownsRecipeWorkspaceRemoval?: RuntimeWorkspacesPart['ownsRecipeWorkspaceRemoval']
}

export type MobileRelayDispatchDeps = {
  runtime: MobileRelayDispatchRuntime
  mobileDesktopRelay: MobileDesktopRelay | null
  mobileRelayHostCatalog: Pick<MobileRelayHostCatalog, 'relayReady'> | null
  isOwnWslRelayHost: OwnWslHostLookup
  buildError: (id: string, code: string, message: string) => RpcResponse
}

function getDefaultScopeHost(runtime: MobileRelayDispatchRuntime): ExecutionHostId {
  const fn = runtime.parts?.host?.getClientDefaultScopeHost ?? runtime.getClientDefaultScopeHost
  return fn ? fn() : 'local'
}

function ownsRecipeWorkspaceRemoval(
  runtime: MobileRelayDispatchRuntime,
  params: Parameters<RuntimeWorkspacesPart['ownsRecipeWorkspaceRemoval']>[0]
): boolean {
  const fn =
    runtime.parts?.workspaces?.ownsRecipeWorkspaceRemoval ?? runtime.ownsRecipeWorkspaceRemoval
  return fn ? fn(params) : false
}

export async function resolveMobileTrackerRequest(
  deps: Pick<
    MobileRelayDispatchDeps,
    'runtime' | 'mobileRelayHostCatalog' | 'isOwnWslRelayHost' | 'buildError'
  >,
  args: {
    request: RpcRequest
    authenticatedSocket: AuthenticatedMobileSocket | undefined
    parentDeviceId: string | undefined
    excludeRemoteHosts: boolean
    reply: (response: string, method?: string) => void
  }
): Promise<RpcRequest | null> {
  const { request, authenticatedSocket, parentDeviceId, excludeRemoteHosts, reply } = args
  if (excludeRemoteHosts && isTrackerAccountSetupMethod(request.method)) {
    const requestedHost =
      request.executionHost === undefined
        ? null
        : parseExecutionHostId(
            typeof request.executionHost === 'string' ? request.executionHost : null
          )
    const defaultHost: ExecutionHostId = getDefaultScopeHost(deps.runtime)
    // Block account setup targeting an excluded default host whether untagged or forced to 'local'.
    if (
      (request.executionHost === undefined || requestedHost?.kind === 'local') &&
      (await isExcludedRemoteHostId(defaultHost, deps.isOwnWslRelayHost))
    ) {
      reply(
        JSON.stringify(
          deps.buildError(
            request.id,
            'forbidden',
            'Remote hosts are excluded for this device; tracker account setup cannot target a remote default host.'
          )
        )
      )
      return null
    }
  }
  if (!isUntaggedTrackerCall(request) || !authenticatedSocket || parentDeviceId) {
    return request
  }
  if (excludeRemoteHosts) {
    const defaultHost = getDefaultScopeHost(deps.runtime)
    if (await isExcludedRemoteHostId(defaultHost, deps.isOwnWslRelayHost)) {
      return request
    }
  }
  return await withDefaultScopeServer(
    request,
    { getClientDefaultScopeHost: () => getDefaultScopeHost(deps.runtime) },
    deps.mobileRelayHostCatalog
  )
}

export async function isExcludedExecutionHostTarget(
  executionHost: unknown,
  isOwnWslRelayHost: OwnWslHostLookup
): Promise<boolean> {
  const target = parseExecutionHostId(typeof executionHost === 'string' ? executionHost : null)
  if (!target || target.kind === 'local') {
    return false
  }
  if (target.kind === 'ssh') {
    return true
  }
  return !(await isOwnWslRelayHost(target.environmentId).catch(() => false))
}

export async function relayOrAdmitMobileRequest(
  deps: MobileRelayDispatchDeps,
  args: {
    request: RpcRequest
    rawMessage: string
    reply: (response: string, method?: string) => void
    sendBinary: RpcBinarySender
    socket: AuthenticatedMobileSocket | undefined
    excludeRemoteHosts: boolean
  }
): Promise<RpcRequest | null> {
  const { request, rawMessage, reply, sendBinary, socket, excludeRemoteHosts } = args
  const { executionHost } = request
  if (executionHost === undefined) {
    return request
  }
  const refuse = (code: string, message: string): null => {
    reply(JSON.stringify(deps.buildError(request.id, code, message)))
    return null
  }
  const target = parseExecutionHostId(typeof executionHost === 'string' ? executionHost : null)
  // Enforce excludeRemoteHosts before worktree.rm recipe routing, paired-desktop routing, or relay forward.
  if (
    excludeRemoteHosts &&
    (await isExcludedExecutionHostTarget(executionHost, deps.isOwnWslRelayHost))
  ) {
    return refuse('forbidden', 'Remote hosts are excluded for this device.')
  }
  if (target?.kind === 'local' || target?.kind === 'ssh') {
    return request
  }
  if (target?.kind === 'runtime' && request.method === 'worktree.rm') {
    const params = WorktreeRemove.safeParse({
      ...(typeof request.params === 'object' && request.params !== null ? request.params : {}),
      hostId: target.id
    })
    try {
      if (params.success && ownsRecipeWorkspaceRemoval(deps.runtime, params.data)) {
        return { ...request, params: params.data }
      }
    } catch (error) {
      return refuse('invalid_argument', error instanceof Error ? error.message : String(error))
    }
  }
  // Phone workspace tags cannot choose routing; only this Mac's table does.
  if (target && MOBILE_RPC_METHOD_ROUTES.get(request.method) === 'paired-desktop') {
    return request
  }
  const local = target && deps.mobileDesktopRelay?.localRequestFor(request, target.environmentId)
  if (local) {
    return local
  }
  if (!target) {
    refuse('invalid_argument', 'Invalid executionHost')
  } else if (!socket) {
    refuse('remote_runtime_unavailable', 'Servers are reachable only over an encrypted pairing')
  } else if (!deps.mobileDesktopRelay) {
    refuse('remote_runtime_unavailable', 'This computer does not relay to servers')
  } else {
    const translated = translateRelayedMobileVirtualFileRequest(request, rawMessage)
    deps.mobileDesktopRelay.forward(
      {
        connectionId: socket.connectionId,
        deviceId: socket.device.deviceId,
        deviceToken: socket.device.clientId,
        clientCapabilities: () => socket.clientCapabilities,
        reply: (response, method) => reply(response, method ?? 'other'),
        sendBinary: (bytes) => {
          sendBinary(bytes, {
            compressible: readTerminalStreamFrameId(bytes) !== null,
            method: 'other'
          })
        }
      },
      target.environmentId,
      translated.request,
      translated.rawMessage,
      translated.rewriteResult ? { rewriteResult: translated.rewriteResult } : undefined
    )
  }
  return null
}
