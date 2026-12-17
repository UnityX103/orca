import {
  isDeviceExcludingRemoteHosts,
  type DeviceAccessPolicy
} from '../../../../shared/remote-runtime/pairing/device-access-policy'
import type { RpcDispatchStreamingOptions } from '../dispatch/dispatcher-stream-options'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  assertDeviceRemoteHostAdmission,
  assertTerminalPtyAllowed,
  assertTerminalTargetAllowed,
  type OwnWslHostLookup
} from './device-remote-host-admission'
import {
  createRemoteHostStreamFilter,
  type OwnWslEnvironmentListLookup,
  type StreamEmitWrapper
} from './device-remote-host-stream-filter'
import { createDeviceRpcStreamEmitterWrapper } from './device-rpc-stream-filter'
import {
  filterDeviceRpcUnaryResult,
  prepareDeviceVisibilityParams
} from './device-rpc-visibility-filter'
import type { DeviceVisibilityRuntime } from './device-visibility-scope'

export type DeviceAccessPolicyResolver = (deviceId: string) => DeviceAccessPolicy | undefined

export type DevicePolicyHostLookups = {
  isOwnWslHost?: OwnWslHostLookup
  listOwnWslEnvironmentIds?: OwnWslEnvironmentListLookup
}

export function resolveDevicePolicyForCall(
  resolvePolicy: DeviceAccessPolicyResolver | undefined,
  pairedDeviceId: string | undefined
): DeviceAccessPolicy | undefined {
  return pairedDeviceId ? resolvePolicy?.(pairedDeviceId) : undefined
}

export function withDeviceDispatchPolicy(
  runtime: OrcaRuntimeService,
  resolvePolicy: DeviceAccessPolicyResolver | undefined,
  lookups: DevicePolicyHostLookups,
  options: RpcDispatchStreamingOptions | undefined
): {
  policy: DeviceAccessPolicy | undefined
  options: RpcDispatchStreamingOptions | undefined
} {
  const policy = resolveDevicePolicyForCall(resolvePolicy, options?.pairedDeviceId)
  const devicePolicy = createDeviceRpcContextGuards(runtime, policy, lookups)
  return { policy, options: devicePolicy ? { ...options, devicePolicy } : options }
}

export type RpcDevicePolicyContext = {
  policy: DeviceAccessPolicy
  isOwnWslHost?: OwnWslHostLookup
  listOwnWslEnvironmentIds?: OwnWslEnvironmentListLookup
  assertTerminalTargetAllowed?: (
    terminalHandle: string,
    resolvedPtyId: string | null
  ) => Promise<void>
  assertTerminalPtyAllowed?: (ptyId: string) => Promise<void>
}

export function createDeviceRpcContextGuards(
  runtime: OrcaRuntimeService,
  policy: DeviceAccessPolicy | undefined,
  lookups?: DevicePolicyHostLookups
): RpcDevicePolicyContext | undefined {
  if (!policy) {
    return undefined
  }
  const excludeRemote = isDeviceExcludingRemoteHosts(policy)
  return {
    policy,
    isOwnWslHost: lookups?.isOwnWslHost,
    listOwnWslEnvironmentIds: lookups?.listOwnWslEnvironmentIds,
    ...(excludeRemote
      ? {
          assertTerminalTargetAllowed: (terminalHandle: string, resolvedPtyId: string | null) =>
            assertTerminalTargetAllowed(runtime, terminalHandle, lookups?.isOwnWslHost, {
              resolvedPtyId
            }),
          assertTerminalPtyAllowed: (ptyId: string) =>
            assertTerminalPtyAllowed(runtime, ptyId, lookups?.isOwnWslHost)
        }
      : {})
  }
}

export async function runUnaryWithDevicePolicy(args: {
  runtime: OrcaRuntimeService
  methodName: string
  params: unknown
  policy: DeviceAccessPolicy | undefined
  lookups?: DevicePolicyHostLookups
  invoke: (effectiveParams: unknown) => Promise<unknown>
}): Promise<unknown> {
  const { runtime, methodName, params, policy, lookups, invoke } = args
  const admittedParams = policy
    ? await assertDeviceRemoteHostAdmission(
        runtime,
        methodName,
        params,
        policy,
        lookups?.isOwnWslHost
      )
    : params
  const preparedParams = prepareDeviceVisibilityParams(methodName, admittedParams, policy)
  const rawResult = await invoke(preparedParams)
  return policy
    ? await filterDeviceRpcUnaryResult(runtime, methodName, rawResult, policy, params, {
        isOwnWslHost: lookups?.isOwnWslHost
      })
    : rawResult
}

export async function createDeviceRpcStreamEmitAdapter(
  runtime: DeviceVisibilityRuntime,
  methodName: string,
  policy: DeviceAccessPolicy | undefined,
  options?: DevicePolicyHostLookups & { signal?: AbortSignal }
): Promise<StreamEmitWrapper | null> {
  if (!policy) {
    return null
  }
  const remoteFilter = isDeviceExcludingRemoteHosts(policy)
    ? await createRemoteHostStreamFilter(runtime, methodName, {
        isOwnWslHost: options?.isOwnWslHost,
        listOwnWslEnvironmentIds: options?.listOwnWslEnvironmentIds,
        signal: options?.signal
      })
    : null
  const syncFilter = await createDeviceRpcStreamEmitterWrapper(runtime, methodName, policy)
  if (!remoteFilter && !syncFilter) {
    return null
  }
  return {
    wrapEmit: (emit) => {
      const afterSync = syncFilter
        ? (chunk: unknown) => {
            const next = syncFilter(chunk)
            if (next !== null) {
              emit(next)
            }
          }
        : emit
      return remoteFilter ? remoteFilter.wrapEmit(afterSync) : afterSync
    },
    dispose: () => {
      remoteFilter?.dispose()
    }
  }
}

export function runStreamingWithDevicePolicy(args: {
  runtime: OrcaRuntimeService
  methodName: string
  params: unknown
  policy: DeviceAccessPolicy | undefined
  emit: (chunk: unknown) => void
  lookups?: DevicePolicyHostLookups
  signal?: AbortSignal
  invoke: (emit: (chunk: unknown) => void, effectiveParams: unknown) => Promise<unknown>
}): Promise<unknown> {
  if (!args.policy) {
    return args.invoke(args.emit, args.params)
  }
  return runGuardedStreamingWithDevicePolicy(args)
}

async function runGuardedStreamingWithDevicePolicy(args: {
  runtime: OrcaRuntimeService
  methodName: string
  params: unknown
  policy: DeviceAccessPolicy | undefined
  emit: (chunk: unknown) => void
  lookups?: DevicePolicyHostLookups
  signal?: AbortSignal
  invoke: (emit: (chunk: unknown) => void, effectiveParams: unknown) => Promise<unknown>
}): Promise<unknown> {
  let dispose: (() => void) | undefined
  try {
    const wrapped = await wrapStreamEmitWithDevicePolicy(args)
    dispose = wrapped.dispose
    return await args.invoke(wrapped.emit, wrapped.effectiveParams)
  } catch (error) {
    dispose?.()
    throw error
  }
}

export async function wrapStreamEmitWithDevicePolicy(args: {
  runtime: OrcaRuntimeService
  methodName: string
  params: unknown
  policy: DeviceAccessPolicy | undefined
  emit: (chunk: unknown) => void
  lookups?: DevicePolicyHostLookups
  signal?: AbortSignal
}): Promise<{ emit: (chunk: unknown) => void; dispose: () => void; effectiveParams: unknown }> {
  const { runtime, methodName, params, policy, emit, lookups, signal } = args
  const effectiveParams = policy
    ? await assertDeviceRemoteHostAdmission(
        runtime,
        methodName,
        params,
        policy,
        lookups?.isOwnWslHost
      )
    : params
  const adapter = policy
    ? await createDeviceRpcStreamEmitAdapter(runtime, methodName, policy, {
        isOwnWslHost: lookups?.isOwnWslHost,
        listOwnWslEnvironmentIds: lookups?.listOwnWslEnvironmentIds,
        signal
      })
    : null
  return adapter
    ? { emit: adapter.wrapEmit(emit), dispose: adapter.dispose, effectiveParams }
    : { emit, dispose: () => {}, effectiveParams }
}

export type DeviceDispatchRunner = {
  runUnary: (
    methodName: string,
    params: unknown,
    options: RpcDispatchStreamingOptions | undefined,
    invoke: (
      effectiveParams: unknown,
      scopedOptions: RpcDispatchStreamingOptions | undefined
    ) => Promise<unknown>
  ) => Promise<unknown>
  runStreaming: (
    methodName: string,
    params: unknown,
    options: RpcDispatchStreamingOptions | undefined,
    emit: (chunk: unknown) => void,
    invoke: (
      emit: (chunk: unknown) => void,
      effectiveParams: unknown,
      scopedOptions: RpcDispatchStreamingOptions | undefined
    ) => Promise<unknown>
  ) => Promise<unknown>
}

export function createDeviceDispatchRunner(
  runtime: OrcaRuntimeService,
  resolvePolicy: DeviceAccessPolicyResolver | undefined,
  lookups: DevicePolicyHostLookups
): DeviceDispatchRunner {
  return {
    runUnary(methodName, params, options, invoke) {
      const scoped = withDeviceDispatchPolicy(runtime, resolvePolicy, lookups, options)
      return runUnaryWithDevicePolicy({
        runtime,
        methodName,
        params,
        policy: scoped.policy,
        lookups,
        invoke: (effectiveParams) => invoke(effectiveParams, scoped.options)
      })
    },
    runStreaming(methodName, params, options, emit, invoke) {
      const scoped = withDeviceDispatchPolicy(runtime, resolvePolicy, lookups, options)
      return runStreamingWithDevicePolicy({
        runtime,
        methodName,
        params,
        policy: scoped.policy,
        emit,
        lookups,
        signal: options?.signal,
        invoke: (filteredEmit, effectiveParams) =>
          invoke(filteredEmit, effectiveParams, scoped.options)
      })
    }
  }
}
