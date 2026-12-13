import type { DeviceAccessPolicy } from '../../../../shared/remote-runtime/pairing/device-access-policy'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  createDeviceRpcStreamEmitterWrapper,
  filterDeviceRpcUnaryResult,
  prepareDeviceVisibilityParams
} from './device-rpc-visibility-filter'

export type DeviceAccessPolicyResolver = (deviceId: string) => DeviceAccessPolicy | undefined

export function resolveDevicePolicyForCall(
  resolvePolicy: DeviceAccessPolicyResolver | undefined,
  pairedDeviceId: string | undefined
): DeviceAccessPolicy | undefined {
  return pairedDeviceId ? resolvePolicy?.(pairedDeviceId) : undefined
}

export async function runUnaryWithDevicePolicy(args: {
  runtime: OrcaRuntimeService
  methodName: string
  params: unknown
  policy: DeviceAccessPolicy | undefined
  invoke: (effectiveParams: unknown) => Promise<unknown>
}): Promise<unknown> {
  const { runtime, methodName, params, policy, invoke } = args
  const preparedParams = prepareDeviceVisibilityParams(methodName, params, policy)
  const rawResult = await invoke(preparedParams)
  return policy
    ? await filterDeviceRpcUnaryResult(runtime, methodName, rawResult, policy, params)
    : rawResult
}

export async function wrapStreamEmitWithDevicePolicy(
  runtime: OrcaRuntimeService,
  methodName: string,
  policy: DeviceAccessPolicy | undefined,
  emit: (chunk: unknown) => void
): Promise<(chunk: unknown) => void> {
  const streamFilter = policy
    ? await createDeviceRpcStreamEmitterWrapper(runtime, methodName, policy)
    : null
  if (!streamFilter) {
    return emit
  }
  return (chunk: unknown) => {
    const next = streamFilter(chunk)
    if (next !== null) {
      emit(next)
    }
  }
}
