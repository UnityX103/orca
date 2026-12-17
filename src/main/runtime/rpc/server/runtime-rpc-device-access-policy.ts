import {
  collectAffectedPolicyDeviceIds,
  type DeviceAccessPolicy
} from '../../../../shared/remote-runtime/pairing/device-access-policy'
import {
  RUNTIME_IDLE_STOPPED_ERROR_CODE,
  RUNTIME_IDLE_STOPPED_MESSAGE
} from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import { listRelayableEnvironments } from '../../../ipc/runtime-environments/mobile-relay/relayable-runtime-environments'
import type { RpcResponse } from '../core'
import type { MobileSocketWiring } from '../mobile/mobile-socket-wiring'
import { errorResponse } from '../responses/rpc-response'
import type { DeviceRegistry } from './pairing/device-registry'
import type { RuntimeRpcStagedReplies } from './runtime-rpc-staged-replies'

export async function listOwnWslRelayHostIds(userDataPath: string): Promise<string[]> {
  const entries = await listRelayableEnvironments(userDataPath).catch(() => [])
  return entries.filter((entry) => entry.reach !== null).map((entry) => entry.environment.id)
}

export function buildIdleStopRefusalResponse(
  rawMessage: string,
  candidateFenced: boolean,
  runtimeId: () => string
): RpcResponse {
  let id = 'unknown'
  try {
    const parsed: unknown = JSON.parse(rawMessage)
    const parsedId =
      typeof parsed === 'object' && parsed !== null && 'id' in parsed ? parsed.id : null
    if (typeof parsedId === 'string' && parsedId.length > 0) {
      id = parsedId
    }
  } catch {}
  if (candidateFenced) {
    return errorResponse(
      id,
      { runtimeId: '' },
      'runtime_unavailable',
      'This server is still completing an update; retry shortly.'
    )
  }
  return errorResponse(
    id,
    { runtimeId: runtimeId() },
    RUNTIME_IDLE_STOPPED_ERROR_CODE,
    RUNTIME_IDLE_STOPPED_MESSAGE
  )
}

export function applyDeviceAccessPolicyChange(deps: {
  deviceRegistry: DeviceRegistry | null
  stagedReplies: RuntimeRpcStagedReplies
  mobileSocketWiring: MobileSocketWiring | null
  onDeviceAccessPolicyChanged?: (() => void) | null
  deviceId: string
  policy: DeviceAccessPolicy | null | undefined
}): boolean {
  const {
    deviceRegistry,
    stagedReplies,
    mobileSocketWiring,
    onDeviceAccessPolicyChanged,
    deviceId,
    policy
  } = deps
  if (!deviceRegistry?.setAccessPolicy(deviceId, policy)) {
    return false
  }
  const affected = collectAffectedPolicyDeviceIds(deviceId, deviceRegistry.listDevices())
  for (const targetId of affected) {
    stagedReplies.dropDevice(targetId)
    mobileSocketWiring?.terminateDeviceConnections(targetId)
  }
  onDeviceAccessPolicyChanged?.()
  return true
}
