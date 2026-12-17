import {
  ALL_EXECUTION_HOSTS_SCOPE,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isWslHookRelayConnectionId } from '../../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import { workspaceKeyOfRow } from '../../../../shared/workspace/identity/workspace-scope'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'
import {
  isExcludedConnectionId,
  isRecordRow,
  isRepoIdExcludedWithHost,
  nonEmptyText,
  repoIdFromWorktreeId,
  resolveBareWorktreeOwnerExclusion,
  splitHostQualifiedRepoKey,
  stripIdPrefix,
  type ExcludedStoreIndex
} from './device-remote-host-index'
import {
  filterDesktopSidebarFactsForRemoteHosts,
  filterProjectSectionsCatalogForRemoteHosts
} from './device-remote-host-catalog-filter'
import { projectUiObjectForExcludedRemoteHosts } from './device-remote-host-settings-projection'

export {
  filterDesktopSidebarFactsForRemoteHosts,
  filterPairedServerRowsForRemoteHosts,
  filterProjectSectionsCatalogForRemoteHosts
} from './device-remote-host-catalog-filter'
export {
  projectSettingsForExcludedRemoteHosts,
  projectUiStateForExcludedRemoteHosts
} from './device-remote-host-settings-projection'

type Row = Record<string, unknown>

export type SyncHostExclusionCheck = (hostId: string | null | undefined) => boolean

export function createSyncHostExclusionCheck(
  ownWslEnvironmentIds: ReadonlySet<string>
): SyncHostExclusionCheck {
  return (hostId) => {
    if (!hostId || hostId === LOCAL_EXECUTION_HOST_ID || hostId === ALL_EXECUTION_HOSTS_SCOPE) {
      return false
    }
    if (isWslHookRelayConnectionId(hostId)) {
      return false
    }
    const parsed = parseExecutionHostId(hostId)
    if (!parsed || parsed.kind === 'local') {
      return false
    }
    return parsed.kind === 'ssh' ? true : !ownWslEnvironmentIds.has(parsed.environmentId)
  }
}

export function isHostQualifiedRepoKeyExcluded(
  key: string,
  index: ExcludedStoreIndex,
  isExcludedHost: SyncHostExclusionCheck
): boolean {
  const { hostId, repoId } = splitHostQualifiedRepoKey(key)
  if (hostId) {
    return isExcludedHost(hostId) || index.excludedRepoHostKeys.has(key)
  }
  return isRepoIdExcludedWithHost(repoId, undefined, index)
}

export function isExcludedWorkspaceSync(
  workspaceId: string | null | undefined,
  index: ExcludedStoreIndex,
  isExcludedHost: SyncHostExclusionCheck,
  explicitHostId?: string | null
): boolean {
  if (explicitHostId && isExcludedHost(explicitHostId)) {
    return true
  }
  if (!workspaceId) {
    return false
  }
  const unprefixed = stripIdPrefix(workspaceId)
  const qualifiedHost = getExecutionHostIdFromWorktreeHostIdentity(unprefixed)
  if (qualifiedHost) {
    return isExcludedHost(qualifiedHost) || index.excludedWorkspaceKeys.has(unprefixed)
  }
  const bare = isWorktreeHostIdentity(unprefixed)
    ? getWorktreeIdFromHostIdentity(unprefixed)
    : unprefixed
  if (
    index.excludedWorkspaceKeys.has(unprefixed) ||
    index.excludedWorkspaceKeys.has(bare) ||
    index.excludedWorkspaceKeys.has(workspaceKeyOfRow(bare))
  ) {
    return true
  }
  if (explicitHostId) {
    const repoId = repoIdFromWorktreeId(bare)
    return !!repoId && isRepoIdExcludedWithHost(repoId, explicitHostId, index)
  }
  const owner = resolveBareWorktreeOwnerExclusion(bare, index)
  return owner === 'excluded' || owner === 'ambiguous'
}

export function isExcludedRepoRowSync(row: Row, isExcludedHost: SyncHostExclusionCheck): boolean {
  if (isExcludedConnectionId(nonEmptyText(row.connectionId))) {
    return true
  }
  const hostId = nonEmptyText(row.executionHostId) ?? nonEmptyText(row.hostId)
  if (hostId && isExcludedHost(hostId)) {
    return true
  }
  const envId = nonEmptyText(row.runtimeOwnerEnvironmentId) ?? nonEmptyText(row.environmentId)
  return !!envId && isExcludedHost(`runtime:${encodeURIComponent(envId)}`)
}

export function isExcludedEntityRowSync(
  row: Row,
  index: ExcludedStoreIndex,
  isExcludedHost: SyncHostExclusionCheck,
  defaultHostId?: string
): boolean {
  let explicitHostId: string | undefined
  for (const key of ['executionHostId', 'hostId', 'executionHost'] as const) {
    const candidate = nonEmptyText(row[key])
    if (candidate) {
      if (isExcludedHost(candidate)) {
        return true
      }
      explicitHostId ??= candidate
    }
  }
  if (isExcludedConnectionId(nonEmptyText(row.connectionId))) {
    return true
  }
  const envId = nonEmptyText(row.runtimeOwnerEnvironmentId) ?? nonEmptyText(row.environmentId)
  if (envId && isExcludedHost(`runtime:${encodeURIComponent(envId)}`)) {
    return true
  }
  const hostId = explicitHostId ?? defaultHostId
  const repoId = nonEmptyText(row.repoId)
  if (repoId && isRepoIdExcludedWithHost(repoId, hostId, index)) {
    return true
  }
  for (const key of ['worktreeId', 'workspaceId', 'workspaceKey', 'key'] as const) {
    if (isExcludedWorkspaceSync(nonEmptyText(row[key]), index, isExcludedHost, hostId)) {
      return true
    }
  }
  return false
}

export function filterSidebarDomainEntityMapForRemoteHosts(
  domainName: string,
  entities: Record<string, unknown>,
  index: ExcludedStoreIndex,
  isExcludedHost: SyncHostExclusionCheck
): Record<string, unknown> {
  switch (domainName) {
    case 'pairedServerHosts':
      return Object.fromEntries(
        Object.entries(entities).filter(([hostId, value]) => {
          if (isRecordRow(value) && isRecordRow(value.host) && 'wsl' in value.host) {
            return value.host.wsl !== undefined
          }
          return !isExcludedHost(hostId)
        })
      )
    case 'pairedServerRows':
    case 'workspaces':
    case 'activity':
    case 'review':
    case 'detected':
    case 'liveContent':
    case 'inProgress':
    case 'creations':
      return Object.fromEntries(
        Object.entries(entities).filter(([key, value]) => {
          const keyHost = getExecutionHostIdFromWorktreeHostIdentity(key)
          if (isExcludedWorkspaceSync(key, index, isExcludedHost)) {
            return false
          }
          return (
            !isRecordRow(value) ||
            !isExcludedEntityRowSync(value, index, isExcludedHost, keyHost ?? undefined)
          )
        })
      )
    case 'repoIcons':
      return Object.fromEntries(
        Object.entries(entities).filter(
          ([key]) => !isHostQualifiedRepoKeyExcluded(key, index, isExcludedHost)
        )
      )
    case 'desktop': {
      const next = filterDesktopSidebarFactsForRemoteHosts(entities, index, isExcludedHost)
      return isRecordRow(next) ? next : entities
    }
    case 'projectCatalog': {
      const next = filterProjectSectionsCatalogForRemoteHosts(entities, index, isExcludedHost)
      return isRecordRow(next) ? next : entities
    }
    case 'view':
      return projectUiObjectForExcludedRemoteHosts(entities, index, isExcludedHost)
    default:
      return entities
  }
}
