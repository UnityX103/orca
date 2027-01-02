import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  isDeviceExcludingRemoteHosts,
  type DeviceAccessPolicy
} from '../../../../shared/remote-runtime/pairing/device-access-policy'
import type { RuntimeCommandsPart } from '../../construction/runtime-commands-part'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimeOrchestrationPart } from '../../orchestration/runtime-orchestration-part'
import { getPairedServerAsk } from '../../orchestration/db/federation/paired-server-asks-store'
import type { TerminalAdmissionRuntime } from './device-remote-host-terminal-admission'
import {
  forbiddenRemoteHostError,
  isExcludedConnectionId,
  isExcludedRemoteHostId,
  isExcludedWorkspaceId,
  isOwnWslEnvironment,
  isRecordRow,
  isRepoIdExcludedWithHost,
  nonEmptyText,
  type ExcludedStoreIndex,
  type OwnWslHostLookup
} from './device-remote-host-index'
import { collectExcludedStoreIndex } from './device-remote-host-store-index'
import {
  assertRepoSelectorAllowed,
  assertRunContextAndTargetsAllowed,
  assertWorkspaceSelectorAllowed
} from './device-remote-host-selectors'
import { assertTerminalTargetAllowed } from './device-remote-host-terminal-admission'

export { collectExcludedStoreIndex } from './device-remote-host-store-index'
export {
  forbiddenRemoteHostError,
  isExcludedConnectionId,
  isExcludedRemoteHostId,
  isExcludedWorkspaceId,
  type ExcludedStoreIndex,
  type OwnWslHostLookup
} from './device-remote-host-index'
export {
  assertTargetHostAllowedForPolicy,
  assertTerminalPtyAllowed,
  assertTerminalTargetAllowed,
  assertWorktreeRemovalTargetAllowed
} from './device-remote-host-terminal-admission'

type AutomationsController = RuntimeCommandsPart['automations']

export type RemoteHostAdmissionRuntime = TerminalAdmissionRuntime & {
  parts?: TerminalAdmissionRuntime['parts'] & {
    commands?: {
      automations?: Pick<AutomationsController, 'ownerPrecondition' | 'show'>
    }
    orchestration?: Pick<
      RuntimeOrchestrationPart,
      'getExistingOrchestrationDb' | 'getOrchestrationDb'
    >
  }
  automationOwnerPrecondition?: AutomationsController['ownerPrecondition']
  showAutomation?: AutomationsController['show']
  getExistingOrchestrationDb?: RuntimeOrchestrationPart['getExistingOrchestrationDb']
  getOrchestrationDb?: RuntimeOrchestrationPart['getOrchestrationDb']
} & Partial<
    Pick<
      OrcaRuntimeService,
      'listResolvedWorktreesForAdmission' | 'workspaceRows' | 'repoIconDataUrls'
    >
  >

export function automationOwnerPreconditionOf(
  runtime: RemoteHostAdmissionRuntime,
  automationId: string
): ReturnType<AutomationsController['ownerPrecondition']> {
  if (runtime.parts?.commands?.automations) {
    return runtime.parts.commands.automations.ownerPrecondition(automationId)
  }
  return runtime.automationOwnerPrecondition?.(automationId) ?? null
}

export function showAutomationOf(
  runtime: RemoteHostAdmissionRuntime,
  automationId: string
): ReturnType<AutomationsController['show']> | undefined {
  if (runtime.parts?.commands?.automations) {
    return runtime.parts.commands.automations.show(automationId)
  }
  return runtime.showAutomation?.(automationId)
}

const SSH_LIST_METHODS = new Set([
  'ssh.listTargets',
  'ssh.listTargetSummaries',
  'ssh.listRemovedTargetLabels',
  'ssh.listEditableTargets'
])

const SKIP_GENERIC_PARAM_ADMISSION_METHODS = new Set([
  'mobileRelay.hosts.worktrees',
  'mobileRelay.hosts.list',
  'mobileRelay.projectSections',
  'automation.list',
  'settings.get',
  'settings.update',
  'ui.get',
  'ui.set'
])

async function assertExistingAutomationAllowed(
  runtime: RemoteHostAdmissionRuntime,
  automationId: string,
  index: ExcludedStoreIndex,
  isOwnWslHost?: OwnWslHostLookup
): Promise<void> {
  if (automationOwnerPreconditionOf(runtime, automationId)?.selector.kind === 'ssh') {
    throw forbiddenRemoteHostError()
  }
  let existing: ReturnType<AutomationsController['show']> | undefined
  try {
    existing = showAutomationOf(runtime, automationId)
  } catch {
    return
  }
  if (!existing) {
    return
  }
  if (
    existing.executionTargetType === 'ssh' ||
    existing.schedulerOwner === 'ssh_bridge' ||
    existing.schedulerOwner === 'remote_host_service' ||
    (existing.runContext &&
      (await isExcludedRemoteHostId(existing.runContext.hostId, isOwnWslHost))) ||
    (existing.projectId &&
      isRepoIdExcludedWithHost(existing.projectId, existing.runContext?.hostId, index)) ||
    (existing.workspaceId &&
      (await isExcludedWorkspaceId(existing.workspaceId, index, isOwnWslHost, {
        explicitHostId: existing.runContext?.hostId,
        failClosedOnAmbiguous: true
      })))
  ) {
    throw forbiddenRemoteHostError()
  }
}

const isSshSelector = (holder: unknown): boolean =>
  isRecordRow(holder) && isRecordRow(holder.selector) && holder.selector.kind === 'ssh'

export async function assertDeviceRemoteHostAdmission(
  runtime: RemoteHostAdmissionRuntime,
  methodName: string,
  params: unknown,
  policy: DeviceAccessPolicy | undefined,
  isOwnWslHost?: OwnWslHostLookup
): Promise<unknown> {
  if (!isDeviceExcludingRemoteHosts(policy)) {
    return params
  }
  if (methodName.startsWith('ssh.')) {
    if (!SSH_LIST_METHODS.has(methodName)) {
      throw forbiddenRemoteHostError()
    }
    return params
  }
  const row = isRecordRow(params) ? params : null
  if (methodName.startsWith('managedServer.')) {
    const raw = nonEmptyText(row?.selector)
    const parsed = raw ? parseExecutionHostId(raw) : null
    const envId = parsed?.kind === 'runtime' ? parsed.environmentId : raw
    if (!envId || !(await isOwnWslEnvironment(envId, isOwnWslHost))) {
      throw forbiddenRemoteHostError()
    }
    return params
  }
  if (
    methodName === 'pairedServerAsks.decide' ||
    methodName === 'pairedServerAsks.setServerAccess'
  ) {
    const db =
      methodName === 'pairedServerAsks.decide'
        ? (runtime.parts?.orchestration?.getExistingOrchestrationDb() ??
          runtime.parts?.orchestration?.getOrchestrationDb() ??
          runtime.getExistingOrchestrationDb?.() ??
          runtime.getOrchestrationDb?.())
        : null
    const messageId = nonEmptyText(row?.messageId)
    const envId =
      methodName === 'pairedServerAsks.decide'
        ? messageId && db
          ? getPairedServerAsk(db, messageId)?.environment_id
          : undefined
        : nonEmptyText(row?.environmentId)
    if (envId && !(await isOwnWslEnvironment(envId, isOwnWslHost))) {
      throw forbiddenRemoteHostError()
    }
    return params
  }
  if (!row || SKIP_GENERIC_PARAM_ADMISSION_METHODS.has(methodName)) {
    return params
  }
  const index = await collectExcludedStoreIndex(runtime, isOwnWslHost)
  if (methodName.startsWith('terminal.') && nonEmptyText(row.terminal)) {
    await assertTerminalTargetAllowed(runtime, nonEmptyText(row.terminal)!, isOwnWslHost, {
      allowUnbound: methodName === 'terminal.subscribe' || methodName === 'terminal.send',
      storeIndex: index
    })
  }
  if (methodName.startsWith('automation.')) {
    if (isSshSelector(row.destination) || isSshSelector(row.expectedOwner)) {
      throw forbiddenRemoteHostError()
    }
    if (methodName === 'automation.create') {
      return await assertRunContextAndTargetsAllowed(row, runtime, index, isOwnWslHost)
    }
    const targetId = nonEmptyText(row.id) ?? nonEmptyText(row.automationId)
    if (targetId) {
      await assertExistingAutomationAllowed(runtime, targetId, index, isOwnWslHost)
    }
    if (methodName === 'automation.update' && isRecordRow(row.updates)) {
      const updates = await assertRunContextAndTargetsAllowed(
        row.updates,
        runtime,
        index,
        isOwnWslHost
      )
      return { ...row, updates }
    }
    return params
  }
  const explicitHostId =
    nonEmptyText(row.hostId) ?? nonEmptyText(row.executionHostId) ?? nonEmptyText(row.executionHost)
  for (const key of ['hostId', 'executionHostId', 'executionHost', 'repoHostId'] as const) {
    if (await isExcludedRemoteHostId(nonEmptyText(row[key]), isOwnWslHost)) {
      throw forbiddenRemoteHostError()
    }
  }
  if (isExcludedConnectionId(nonEmptyText(row.connectionId))) {
    throw forbiddenRemoteHostError()
  }
  let next: Record<string, unknown> | null = null
  const setField = (key: string, value: unknown) => {
    next ??= { ...row }
    next[key] = value
  }
  if ('approvedHostId' in row) {
    next ??= { ...row }
    delete next.approvedHostId
  }
  let pinnedHostId: string | undefined
  const pinHost = (hostId: string) => {
    if (pinnedHostId && pinnedHostId !== hostId) {
      throw forbiddenRemoteHostError()
    }
    pinnedHostId = hostId
    setField('approvedHostId', hostId)
  }
  for (const key of [
    'worktree',
    'worktreeId',
    'workspaceId',
    'workspace',
    'folderWorkspaceId'
  ] as const) {
    const selector = nonEmptyText(row[key])
    if (selector) {
      const pinned = await assertWorkspaceSelectorAllowed(
        selector,
        explicitHostId,
        runtime,
        index,
        isOwnWslHost
      )
      setField(key, key === 'worktree' || key === 'workspace' ? pinned.selector : pinned.worktreeId)
      pinHost(pinned.hostId)
      if (methodName === 'worktree.rm' || 'hostId' in row) {
        setField('hostId', pinned.hostId)
      }
    }
  }
  const repoSelector = nonEmptyText(row.repo) ?? nonEmptyText(row.repoId)
  if (repoSelector) {
    const pinnedRepo = await assertRepoSelectorAllowed(
      repoSelector,
      nonEmptyText(row.repoHostId) ?? explicitHostId,
      index,
      isOwnWslHost
    )
    pinHost(pinnedRepo.hostId)
    if (nonEmptyText(row.repo)) {
      setField('repo', `id:${pinnedRepo.repoId}`)
      setField('repoHostId', pinnedRepo.hostId)
    }
    if (nonEmptyText(row.repoId)) {
      setField('repoId', pinnedRepo.repoId)
    }
  }
  const setupId = nonEmptyText(row.setupId) ?? nonEmptyText(row.projectHostSetupId)
  if (setupId && index.excludedSetupIds.has(setupId)) {
    throw forbiddenRemoteHostError()
  }
  return next ?? params
}
