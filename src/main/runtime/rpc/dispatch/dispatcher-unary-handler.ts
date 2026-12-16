import { MOBILE_TASK_FILE_METHODS } from '../server/runtime-rpc-mobile-method-routing'
import { afterRequestWrites } from '../../../persistence/request-write-scope'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { runWithActiveRpcCaller } from '../callers/active-call'
import type { RpcContext, RpcMethod, RpcRequest } from '../core'
import type { OrchestrationDispatchRouting } from '../orchestration/orchestration-dispatch-routing'
import { recordRuntimeFeatureInteraction } from './runtime-feature-interaction'

type LegacyResolution = Awaited<ReturnType<OrchestrationDispatchRouting['resolveLegacy']>>
type UnhandledLegacyCompatibility = Extract<LegacyResolution['compatibility'], { handled: false }>
type MutationCallback = Parameters<OrchestrationDispatchRouting['runWithMutationReceipt']>[4]
type MutationArg = Parameters<MutationCallback>[1]

export async function routeUnaryBrowserRpc(
  runtime: OrcaRuntimeService,
  request: RpcRequest,
  params: unknown,
  context: RpcContext
): Promise<{ handled: true; result: unknown } | { handled: false }> {
  // Runtime test fakes may omit client-hosted browser routing.
  const clientHostedBrowser = await (runtime.routeClientHostedBrowserRpc?.(
    request.method,
    params,
    context.caller
  ) ?? { handled: false as const })
  if (clientHostedBrowser.handled) {
    recordRuntimeFeatureInteraction(
      runtime,
      request.method,
      clientHostedBrowser.result,
      undefined,
      request.params
    )
    return { handled: true, result: clientHostedBrowser.result }
  }
  const desktopBrowser = await (runtime.routeDesktopBrowserBridgeRpc?.(
    request.method,
    params,
    context
  ) ?? { handled: false as const })
  return desktopBrowser.handled
    ? { handled: true, result: desktopBrowser.result }
    : { handled: false }
}

export function invokeLocalRpcMethodHandler(args: {
  method: RpcMethod
  request: RpcRequest
  effectiveParams: unknown
  context: RpcContext
  compatibility: UnhandledLegacyCompatibility
  legacyCoordinator: LegacyResolution['legacyCoordinator']
  callerFingerprint: string | undefined
  mutation: MutationArg
}): unknown {
  const {
    method,
    request,
    effectiveParams,
    context,
    compatibility,
    legacyCoordinator,
    callerFingerprint,
    mutation
  } = args
  const legacyCoordinatorRunId = legacyCoordinator?.revalidate()
  // Switch point: with main owning the layout, no reply goes out before the writes its call queued commit.
  // A layout-write method's reply already waits, and names the frame after its writes.
  const answer = (call: () => unknown): unknown =>
    method.answersLayoutWrite !== true ? afterRequestWrites(async () => call()) : call()
  return runWithActiveRpcCaller(
    context.caller,
    () =>
      answer(() =>
        method.handler(effectiveParams, {
          ...context,
          authenticatedCallerFingerprint: mutation?.identity.callerFingerprint ?? callerFingerprint,
          recordMutationReceipt: mutation?.recordReceipt,
          markWorkerDoneMutationEffectFree: mutation?.markWorkerDoneEffectFree,
          markMutationEffectPossible: mutation?.markEffectPossible,
          checkpointMutationReceipt: mutation?.checkpointReceipt,
          pendingMutationCheckpoint: mutation?.pendingCheckpoint,
          orchestrationMutation: mutation?.identity,
          replayedMutationReceipt: mutation?.replayedReceipt,
          legacyCoordinatorRunId,
          legacyCoordinatorAuthority: legacyCoordinator?.authority,
          revalidateLegacyCoordinator: legacyCoordinator?.revalidate,
          orchestrationCompatibilityCallerAuthority:
            compatibility.orchestrationCompatibilityCallerAuthority,
          orchestrationCompatibilityEvidence: request.orchestrationCompatibilityEvidence
        })
      ),
    request.orchestrationCompatibilityEvidence?.agentSessionId,
    context.deviceSelf?.clientInstanceId(),
    context.clientKind === 'mobile' &&
      context.clientCapabilities?.includes('mobile.task-folders.v1') === true &&
      MOBILE_TASK_FILE_METHODS.has(request.method)
  )
}
