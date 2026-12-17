import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { RpcContext } from '../core'
import {
  isExcludedConnectionId,
  isOwnWslEnvironment,
  isRecordRow,
  isRepoIdExcludedWithHost,
  nonEmptyText,
  splitHostQualifiedRepoKey,
  type ExcludedStoreIndex,
  type OwnWslHostLookup
} from './device-remote-host-index'
import {
  createSyncHostExclusionCheck,
  isExcludedWorkspaceSync,
  type SyncHostExclusionCheck
} from './device-remote-host-sidebar-filter'

export {
  collectAllowedRepoIconIds,
  filterRepoIconsReplyArray,
  remapDeferredCatalogIcons
} from './device-remote-host-icon-policy'

type Row = Record<string, unknown>

function collectRuntimeEnvIds(value: unknown, out: Set<string>, depth = 0): void {
  if (depth > 5 || value === null || value === undefined) {
    return
  }
  if (typeof value === 'string') {
    const hostPart = splitHostQualifiedRepoKey(value).hostId ?? value
    const parsed = parseExecutionHostId(hostPart)
    if (parsed?.kind === 'runtime') {
      out.add(parsed.environmentId)
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectRuntimeEnvIds(item, out, depth + 1)
    }
    return
  }
  if (isRecordRow(value)) {
    for (const [key, entry] of Object.entries(value)) {
      const keyHost = splitHostQualifiedRepoKey(key).hostId ?? key
      const parsedKey = parseExecutionHostId(keyHost)
      if (parsedKey?.kind === 'runtime') {
        out.add(parsedKey.environmentId)
      }
      if (
        (key === 'environmentId' ||
          key === 'onClient' ||
          key === 'activeRuntimeEnvironmentId' ||
          key === 'runtimeOwnerEnvironmentId') &&
        typeof entry === 'string' &&
        entry.length > 0
      ) {
        out.add(entry)
      }
      collectRuntimeEnvIds(entry, out, depth + 1)
    }
  }
}

export async function resolveSyncHostExclusion(
  sources: readonly unknown[],
  isOwnWslHost?: OwnWslHostLookup,
  preApprovedOwnWslIds?: ReadonlySet<string>
): Promise<SyncHostExclusionCheck> {
  const candidates = new Set<string>()
  for (const source of sources) {
    collectRuntimeEnvIds(source, candidates)
  }
  const ownWsl = new Set<string>(preApprovedOwnWslIds)
  await Promise.all(
    [...candidates].map(async (envId) => {
      if (!ownWsl.has(envId) && (await isOwnWslEnvironment(envId, isOwnWslHost))) {
        ownWsl.add(envId)
      }
    })
  )
  return createSyncHostExclusionCheck(ownWsl)
}

export function filterHostScopeMetadata(
  result: unknown,
  isExcludedHost: SyncHostExclusionCheck
): unknown {
  if (!isRecordRow(result) || !isRecordRow(result.hostScope)) {
    return result
  }
  const nextScope: Row = { ...result.hostScope }
  if (Array.isArray(nextScope.hostIds)) {
    nextScope.hostIds = nextScope.hostIds.filter(
      (id) => typeof id === 'string' && !isExcludedHost(id)
    )
  }
  if (Array.isArray(nextScope.omittedHostIds)) {
    nextScope.omittedHostIds = nextScope.omittedHostIds.filter(
      (id) => typeof id === 'string' && !isExcludedHost(id)
    )
  }
  return { ...result, hostScope: nextScope }
}

export function isExcludedRunContext(
  runContext: unknown,
  index: ExcludedStoreIndex,
  isExcludedHost: SyncHostExclusionCheck
): boolean {
  if (!isRecordRow(runContext)) {
    return false
  }
  const hostId = nonEmptyText(runContext.hostId)
  if (isExcludedHost(hostId)) {
    return true
  }
  const repoId = nonEmptyText(runContext.repoId)
  if (repoId && isRepoIdExcludedWithHost(repoId, hostId, index)) {
    return true
  }
  const setupId = nonEmptyText(runContext.projectHostSetupId)
  if (setupId && index.excludedSetupIds.has(setupId)) {
    return true
  }
  return isExcludedWorkspaceSync(nonEmptyText(runContext.worktreeId), index, isExcludedHost, hostId)
}

export function isExcludedPolicyRow(
  row: Row,
  index: ExcludedStoreIndex,
  isExcludedHost: SyncHostExclusionCheck
): boolean {
  let explicitHostId: string | undefined
  for (const key of [
    'executionHostId',
    'hostId',
    'executionHost',
    'workspaceExecutionHostId'
  ] as const) {
    const candidate = nonEmptyText(row[key])
    if (candidate) {
      if (isExcludedHost(candidate)) {
        return true
      }
      explicitHostId ??= candidate
    }
  }
  const envId = nonEmptyText(row.runtimeOwnerEnvironmentId) ?? nonEmptyText(row.environmentId)
  if (
    isExcludedConnectionId(nonEmptyText(row.connectionId)) ||
    (envId && isExcludedHost(`runtime:${encodeURIComponent(envId)}`)) ||
    isExcludedRunContext(row.runContext, index, isExcludedHost)
  ) {
    return true
  }
  const repoId = nonEmptyText(row.repoId)
  if (repoId && isRepoIdExcludedWithHost(repoId, explicitHostId, index)) {
    return true
  }
  for (const key of ['worktreeId', 'workspaceId', 'workspaceKey', 'worktree'] as const) {
    if (isExcludedWorkspaceSync(nonEmptyText(row[key]), index, isExcludedHost, explicitHostId)) {
      return true
    }
  }
  return false
}

export function isExcludedAutomationRecord(
  automation: Row,
  index: ExcludedStoreIndex,
  isExcludedHost: SyncHostExclusionCheck
): boolean {
  if (
    automation.executionTargetType === 'ssh' ||
    automation.schedulerOwner === 'ssh_bridge' ||
    automation.schedulerOwner === 'remote_host_service'
  ) {
    return true
  }
  const runContext = isRecordRow(automation.runContext) ? automation.runContext : null
  if (isExcludedRunContext(runContext, index, isExcludedHost)) {
    return true
  }
  const rcHost = runContext ? nonEmptyText(runContext.hostId) : undefined
  const projectId = nonEmptyText(automation.projectId)
  if (projectId && isRepoIdExcludedWithHost(projectId, rcHost, index)) {
    return true
  }
  return isExcludedWorkspaceSync(
    nonEmptyText(automation.workspaceId),
    index,
    isExcludedHost,
    rcHost
  )
}

export function filterBotGroupRemoteMembers(
  group: Row,
  isExcludedHost: SyncHostExclusionCheck
): Row {
  if (!Array.isArray(group.remoteMembers)) {
    return group
  }
  return {
    ...group,
    remoteMembers: group.remoteMembers.filter((m) => {
      const envId = isRecordRow(m) ? nonEmptyText(m.environmentId) : undefined
      return !!envId && !isExcludedHost(`runtime:${encodeURIComponent(envId)}`)
    })
  }
}

export function wrapMobileRelayHostsForDevice(
  catalog: NonNullable<RpcContext['mobileRelayHosts']>,
  isOwnWslHost: OwnWslHostLookup
): NonNullable<RpcContext['mobileRelayHosts']> {
  return {
    async list(reader) {
      const result = await catalog.list(reader)
      return { hosts: result.hosts.filter((host) => host.wsl !== undefined) }
    },
    async worktrees(hostId, reader, options) {
      const parsed = parseExecutionHostId(hostId)
      if (
        parsed?.kind !== 'runtime' ||
        !(await isOwnWslEnvironment(parsed.environmentId, isOwnWslHost))
      ) {
        return { worktrees: null }
      }
      return catalog.worktrees(hostId, reader, options)
    },
    async projectCatalogs(onCatalogsChanged) {
      const catalogs = await catalog.projectCatalogs(onCatalogsChanged)
      const kept: typeof catalogs = []
      for (const entry of catalogs) {
        const parsed = parseExecutionHostId(entry.hostId)
        if (
          parsed?.kind === 'runtime' &&
          (await isOwnWslEnvironment(parsed.environmentId, isOwnWslHost))
        ) {
          kept.push(entry)
        }
      }
      return kept
    },
    ...(catalog.pauseProjectCatalogs
      ? { pauseProjectCatalogs: () => catalog.pauseProjectCatalogs?.() }
      : {}),
    ...(catalog.releaseRowHolds
      ? { releaseRowHolds: (connectionId) => catalog.releaseRowHolds?.(connectionId) }
      : {})
  }
}
