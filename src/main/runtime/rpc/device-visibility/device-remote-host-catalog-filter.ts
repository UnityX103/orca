import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getExecutionHostIdFromWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import {
  isRecordRow,
  isRepoIdExcludedWithHost,
  nonEmptyText,
  repoHostKey,
  type ExcludedStoreIndex
} from './device-remote-host-index'
import {
  isExcludedEntityRowSync,
  isExcludedRepoRowSync,
  isExcludedWorkspaceSync,
  isHostQualifiedRepoKeyExcluded,
  type SyncHostExclusionCheck
} from './device-remote-host-sidebar-filter'
import { projectUiObjectForExcludedRemoteHosts } from './device-remote-host-settings-projection'

type Row = Record<string, unknown>

export function filterProjectSectionsCatalogForRemoteHosts(
  catalog: unknown,
  index: ExcludedStoreIndex,
  isExcludedHost: SyncHostExclusionCheck
): unknown {
  if (!isRecordRow(catalog)) {
    return catalog
  }
  const next: Row = { ...catalog }
  if (Array.isArray(catalog.repos)) {
    next.repos = catalog.repos.filter(
      (repo) => isRecordRow(repo) && !isExcludedRepoRowSync(repo, isExcludedHost)
    )
  }
  const allSetupProjectIds = new Set<string>()
  const keptSetupProjectIds = new Set<string>()
  if (Array.isArray(catalog.setups)) {
    next.setups = catalog.setups.filter((setup) => {
      if (!isRecordRow(setup)) {
        return false
      }
      const projectId = nonEmptyText(setup.projectId)
      if (projectId) {
        allSetupProjectIds.add(projectId)
      }
      const setupId = nonEmptyText(setup.id)
      if (
        (setupId && index.excludedSetupIds.has(setupId)) ||
        isExcludedEntityRowSync(setup, index, isExcludedHost)
      ) {
        return false
      }
      if (projectId) {
        keptSetupProjectIds.add(projectId)
      }
      return true
    })
  }
  if (Array.isArray(catalog.projects)) {
    next.projects = catalog.projects.filter((project) => {
      if (!isRecordRow(project)) {
        return false
      }
      const id = nonEmptyText(project.id)
      if (!id) {
        return false
      }
      return allSetupProjectIds.has(id)
        ? keptSetupProjectIds.has(id)
        : !index.excludedProjectIds.has(id)
    })
  }
  if (Array.isArray(catalog.projectGroups)) {
    next.projectGroups = catalog.projectGroups.filter(
      (group) => isRecordRow(group) && !isExcludedEntityRowSync(group, index, isExcludedHost)
    )
  }
  return next
}

export function filterDesktopSidebarFactsForRemoteHosts(
  facts: unknown,
  index: ExcludedStoreIndex,
  isExcludedHost: SyncHostExclusionCheck
): unknown {
  if (!isRecordRow(facts)) {
    return facts
  }
  const next: Row = { ...facts, sshHosts: {} }
  if (isRecordRow(facts.desktopActive)) {
    const hostId = nonEmptyText(facts.desktopActive.hostId)
    const worktreeId = nonEmptyText(facts.desktopActive.worktreeId)
    if (
      isExcludedHost(hostId) ||
      isExcludedWorkspaceSync(worktreeId, index, isExcludedHost, hostId)
    ) {
      next.desktopActive = { hostId: null, worktreeId: null }
    }
  }
  if (Array.isArray(facts.pinnedWorkspaceIds)) {
    next.pinnedWorkspaceIds = facts.pinnedWorkspaceIds.filter(
      (id) => typeof id === 'string' && !isExcludedWorkspaceSync(id, index, isExcludedHost)
    )
  }
  if (Array.isArray(facts.repoOrder)) {
    next.repoOrder = facts.repoOrder.filter((entry) => {
      if (!isRecordRow(entry)) {
        return false
      }
      const hostId = nonEmptyText(entry.hostId)
      if (isExcludedHost(hostId)) {
        return false
      }
      const repoId = nonEmptyText(entry.repoId)
      if (!repoId) {
        return true
      }
      return hostId
        ? !index.excludedRepoHostKeys.has(repoHostKey(hostId, repoId))
        : !isRepoIdExcludedWithHost(repoId, undefined, index)
    })
  }
  if (Array.isArray(facts.workspaceHostOrder)) {
    next.workspaceHostOrder = facts.workspaceHostOrder.filter(
      (hostId) => typeof hostId === 'string' && !isExcludedHost(hostId)
    )
  }
  if (typeof facts.focusedHostId === 'string' && isExcludedHost(facts.focusedHostId)) {
    next.focusedHostId = LOCAL_EXECUTION_HOST_ID
  }
  for (const field of ['hostLabels', 'wslHosts'] as const) {
    if (isRecordRow(facts[field])) {
      next[field] = Object.fromEntries(
        Object.entries(facts[field]).filter(([hostId]) => !isExcludedHost(hostId))
      )
    }
  }
  return next
}

export function filterPairedServerRowsForRemoteHosts(
  result: unknown,
  isExcludedHost: SyncHostExclusionCheck
): unknown {
  if (!isRecordRow(result)) {
    return result
  }
  const next: Row = { ...result }
  if (Array.isArray(result.servers)) {
    next.servers = result.servers.filter((server) => {
      if (!isRecordRow(server)) {
        return false
      }
      if (isRecordRow(server.host) && 'wsl' in server.host) {
        return server.host.wsl !== undefined
      }
      return !isExcludedHost(nonEmptyText(server.hostId))
    })
  }
  if (isRecordRow(result.rows)) {
    next.rows = Object.fromEntries(
      Object.entries(result.rows).filter(
        ([key]) => !isExcludedHost(getExecutionHostIdFromWorktreeHostIdentity(key))
      )
    )
  }
  return next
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
