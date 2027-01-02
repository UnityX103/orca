import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { TerminalLaunchesPart } from '../../terminal/launch/terminal-launches-part'
import type { TerminalRecordsPart } from '../../terminal/records/terminal-records-part'
import { ptyWorkspaceOf } from '../../terminal/records/pty-audience'
import type { RuntimeWorktreeRemovalTarget } from '../../workspaces/catalog/runtime-worktree-selection'
import { runtimeStoreOf, type DeviceVisibilityRuntime } from './device-visibility-scope'
import {
  forbiddenRemoteHostError,
  isExcludedRemoteHostId,
  isExcludedWorkspaceId,
  isProvenLocalWorkspace,
  isRepoIdExcludedWithHost,
  type ExcludedStoreIndex,
  type OwnWslHostLookup
} from './device-remote-host-index'
import { collectExcludedStoreIndex } from './device-remote-host-store-index'

export type TerminalAdmissionRuntime = DeviceVisibilityRuntime & {
  parts?: DeviceVisibilityRuntime['parts'] & {
    records?: Pick<
      TerminalRecordsPart,
      'getTerminalPtyIdForHandle' | 'resolveLiveLeafForHandle' | 'resolveLeafForHandle'
    >
    launches?: Pick<TerminalLaunchesPart, 'getPtyExecutionHostMetadata'>
  }
  getTerminalPtyIdForHandle?: TerminalRecordsPart['getTerminalPtyIdForHandle']
  resolveLiveLeafForHandle?: TerminalRecordsPart['resolveLiveLeafForHandle']
  resolveLeafForHandle?: TerminalRecordsPart['resolveLeafForHandle']
  getPtyExecutionHostMetadata?: TerminalLaunchesPart['getPtyExecutionHostMetadata']
}

export function ptyExecutionHostMetadataOf(
  runtime: TerminalAdmissionRuntime,
  ptyId: string
): ReturnType<TerminalLaunchesPart['getPtyExecutionHostMetadata']> | undefined {
  const fn =
    runtime.parts?.launches?.getPtyExecutionHostMetadata ?? runtime.getPtyExecutionHostMetadata
  return fn?.(ptyId)
}

export function resolveTerminalPtyId(
  runtime: TerminalAdmissionRuntime,
  handle: string
): string | null {
  try {
    const getPtyId =
      runtime.parts?.records?.getTerminalPtyIdForHandle ?? runtime.getTerminalPtyIdForHandle
    const fromHandle = getPtyId?.(handle)
    if (fromHandle) {
      return fromHandle
    }
  } catch {
    // Handle may not have a live PTY yet; fall through to leaf lookup.
  }
  const resolveLive =
    runtime.parts?.records?.resolveLiveLeafForHandle ?? runtime.resolveLiveLeafForHandle
  const resolveLeaf = runtime.parts?.records?.resolveLeafForHandle ?? runtime.resolveLeafForHandle
  const fromLeaf = resolveLive?.(handle)?.ptyId ?? resolveLeaf?.(handle)?.ptyId
  if (fromLeaf) {
    return fromLeaf
  }
  return ptyExecutionHostMetadataOf(runtime, handle)?.executionHostId ? handle : null
}

export async function assertTerminalPtyAllowed(
  runtime: TerminalAdmissionRuntime,
  ptyId: string,
  isOwnWslHost?: OwnWslHostLookup,
  existingIndex?: ExcludedStoreIndex
): Promise<void> {
  const index = existingIndex ?? (await collectExcludedStoreIndex(runtime, isOwnWslHost))
  const meta = ptyExecutionHostMetadataOf(runtime, ptyId)
  const workspaceId = ptyWorkspaceOf(ptyId)
  if (meta?.executionHostId) {
    if (await isExcludedRemoteHostId(meta.executionHostId, isOwnWslHost)) {
      throw forbiddenRemoteHostError()
    }
    if (workspaceId && (await isExcludedWorkspaceId(workspaceId, index, isOwnWslHost))) {
      throw forbiddenRemoteHostError()
    }
    return
  }
  // Fail-closed: empty metadata `{}` must never be assumed local without proven local ownership.
  if (
    workspaceId &&
    !(await isExcludedWorkspaceId(workspaceId, index, isOwnWslHost)) &&
    isProvenLocalWorkspace(workspaceId, index)
  ) {
    return
  }
  throw forbiddenRemoteHostError()
}

export async function assertTerminalTargetAllowed(
  runtime: TerminalAdmissionRuntime,
  terminalHandle: string,
  isOwnWslHost?: OwnWslHostLookup,
  options?: {
    allowUnbound?: boolean
    resolvedPtyId?: string | null
    storeIndex?: ExcludedStoreIndex
  }
): Promise<void> {
  const index = options?.storeIndex ?? (await collectExcludedStoreIndex(runtime, isOwnWslHost))
  const ptyId =
    options?.resolvedPtyId !== undefined
      ? options.resolvedPtyId
      : resolveTerminalPtyId(runtime, terminalHandle)
  if (ptyId) {
    await assertTerminalPtyAllowed(runtime, ptyId, isOwnWslHost, index)
    return
  }
  if (await isExcludedWorkspaceId(terminalHandle, index, isOwnWslHost)) {
    throw forbiddenRemoteHostError()
  }
  if (options?.allowUnbound) {
    return
  }
  const workspaceId = ptyWorkspaceOf(terminalHandle)
  if (
    !workspaceId ||
    (await isExcludedWorkspaceId(workspaceId, index, isOwnWslHost)) ||
    !isProvenLocalWorkspace(workspaceId, index)
  ) {
    throw forbiddenRemoteHostError()
  }
}

export async function assertTargetHostAllowedForPolicy(
  policy: { policy: { excludeRemoteHosts?: boolean }; isOwnWslHost?: OwnWslHostLookup } | undefined,
  targetHostId: string | undefined
): Promise<void> {
  if (!policy?.policy.excludeRemoteHosts) {
    return
  }
  if (!targetHostId || (await isExcludedRemoteHostId(targetHostId, policy.isOwnWslHost))) {
    throw forbiddenRemoteHostError()
  }
}

export async function assertWorktreeRemovalTargetAllowed<T extends RuntimeWorktreeRemovalTarget>(
  policy: { policy: { excludeRemoteHosts?: boolean }; isOwnWslHost?: OwnWslHostLookup } | undefined,
  target: T,
  resolvedHostId?: ExecutionHostId,
  runtime?: Pick<DeviceVisibilityRuntime, 'parts' | 'requireStore'>
): Promise<T> {
  if (!policy?.policy.excludeRemoteHosts) {
    return target
  }
  if (resolvedHostId && (await isExcludedRemoteHostId(resolvedHostId, policy.isOwnWslHost))) {
    throw forbiddenRemoteHostError()
  }
  if (target.owner?.kind === 'ambiguous') {
    throw forbiddenRemoteHostError()
  }
  const ownerHost =
    target.owner?.kind === 'resolved' ? getRepoExecutionHostId(target.owner.repo) : undefined
  const registeredHost = target.registered?.hostId
  // Never let caller-supplied resolvedHostId override or synthesize actual owner/registered host.
  const observedHosts = [ownerHost, registeredHost].filter((h): h is ExecutionHostId => Boolean(h))
  if (observedHosts.length === 0 || (ownerHost && registeredHost && ownerHost !== registeredHost)) {
    throw forbiddenRemoteHostError()
  }
  for (const actualHost of observedHosts) {
    if (
      (await isExcludedRemoteHostId(actualHost, policy.isOwnWslHost)) ||
      (resolvedHostId && actualHost !== resolvedHostId)
    ) {
      throw forbiddenRemoteHostError()
    }
  }
  if (runtime && runtimeStoreOf(runtime)) {
    const index = await collectExcludedStoreIndex(runtime, policy.isOwnWslHost)
    for (const actualHost of observedHosts) {
      if (isRepoIdExcludedWithHost(target.repoId, actualHost, index)) {
        throw forbiddenRemoteHostError()
      }
    }
  }
  return target
}

export async function resolveGuardedWorktreeRemovalTarget<T extends RuntimeWorktreeRemovalTarget>(
  context: {
    runtime: DeviceVisibilityRuntime & {
      parts?: DeviceVisibilityRuntime['parts'] & {
        workspaces?: {
          resolveWorktreeRemovalTarget: (selector: string, hostId?: ExecutionHostId) => Promise<T>
        }
      }
      resolveWorktreeRemovalTarget?: (selector: string, hostId?: ExecutionHostId) => Promise<T>
    }
    devicePolicy?: { policy: { excludeRemoteHosts?: boolean }; isOwnWslHost?: OwnWslHostLookup }
  },
  selector: string,
  resolvedHostId: ExecutionHostId | undefined
): Promise<T> {
  const resolveTarget =
    context.runtime.parts?.workspaces?.resolveWorktreeRemovalTarget.bind(
      context.runtime.parts.workspaces
    ) ?? context.runtime.resolveWorktreeRemovalTarget?.bind(context.runtime)
  if (!resolveTarget) {
    throw new Error('Worktree removal target resolution is unavailable.')
  }
  const target = await resolveTarget(selector, resolvedHostId)
  return assertWorktreeRemovalTargetAllowed(
    context.devicePolicy,
    target,
    resolvedHostId,
    context.runtime
  )
}
