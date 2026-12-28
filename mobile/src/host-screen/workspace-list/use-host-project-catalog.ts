import { useMemo } from 'react'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { useKeptByKey } from '../../hooks/use-kept-by-key'
import { buildProjectSectionCatalog } from '../../worktree/project-sections/project-section-catalog'
import type { ProjectSectionCatalog } from '../../worktree/project-sections/project-section-catalog'
import { rowFiltersForView } from '../../worktree/workspace-list/workspace-view-settings'
import type { SectionRepo } from '../../worktree/workspace-list/workspace-list-types'
import type { HostScreenState } from '../use-host-screen-state'

export function resolveVisibleHostIdsForExclusion(
  visibleHostIds: readonly ExecutionHostId[] | null,
  listedServerHostIds: readonly ExecutionHostId[],
  excludeRemoteHosts: boolean
): readonly ExecutionHostId[] | null {
  if (!excludeRemoteHosts) {
    return visibleHostIds
  }
  const allowed: ExecutionHostId[] = [LOCAL_EXECUTION_HOST_ID, ...listedServerHostIds]
  if (!visibleHostIds) {
    return allowed
  }
  const narrowed = visibleHostIds.filter((id) => allowed.includes(id))
  return narrowed.length > 0 ? narrowed : allowed
}

export function useHostExclusionFilters(
  state: Pick<HostScreenState, 'serverWorkspaces' | 'view'>,
  rawRepos: readonly SectionRepo[],
  excludeRemoteHosts: boolean
) {
  const effectiveVisibleHostIds = useMemo(
    () =>
      resolveVisibleHostIdsForExclusion(
        state.view.filters.visibleHostIds,
        state.serverWorkspaces.hosts.map((host) => host.hostId),
        excludeRemoteHosts
      ),
    [state.view.filters.visibleHostIds, state.serverWorkspaces.hosts, excludeRemoteHosts]
  )
  const effectiveView = useMemo(
    () =>
      effectiveVisibleHostIds === state.view.filters.visibleHostIds
        ? state.view
        : {
            ...state.view,
            filters: { ...state.view.filters, visibleHostIds: effectiveVisibleHostIds }
          },
    [state.view, effectiveVisibleHostIds]
  )
  const filterCatalogRepos = useMemo(() => {
    if (!excludeRemoteHosts || !effectiveVisibleHostIds) {
      return rawRepos
    }
    const allowed = new Set(effectiveVisibleHostIds)
    return rawRepos.filter((repo) => allowed.has(getRepoExecutionHostId(repo)))
  }, [rawRepos, excludeRemoteHosts, effectiveVisibleHostIds])
  const rowFilters = useMemo(() => rowFiltersForView(effectiveView), [effectiveView])
  return { effectiveVisibleHostIds, effectiveView, rowFilters, filterCatalogRepos }
}

/** The legacy list's Project catalog, naming the servers whose rows list under their own pairing. */
export function useHostProjectCatalog(
  state: HostScreenState,
  excludeRemoteHosts = false
): ProjectSectionCatalog {
  const { servedProjectSections, desktopRepos, hostProjectGroups, view, serverWorkspaces } = state
  const unlistedHostIds = useKeptByKey(
    serverWorkspaces.unlistedHostIds?.join('\n') ?? '',
    serverWorkspaces.unlistedHostIds
  )
  const listedServerHostIds = useMemo(
    () => serverWorkspaces.hosts.map((host) => host.hostId),
    [serverWorkspaces.hosts]
  )
  const effectiveVisibleHostIds = useMemo(
    () =>
      resolveVisibleHostIdsForExclusion(
        view.filters.visibleHostIds,
        listedServerHostIds,
        excludeRemoteHosts
      ),
    [view.filters.visibleHostIds, listedServerHostIds, excludeRemoteHosts]
  )
  return useMemo(() => {
    const catalog = buildProjectSectionCatalog(
      servedProjectSections,
      desktopRepos,
      hostProjectGroups,
      effectiveVisibleHostIds,
      view.projectOrderBy
    )
    return unlistedHostIds?.length ? { ...catalog, unlistedHostIds } : catalog
  }, [
    servedProjectSections,
    desktopRepos,
    hostProjectGroups,
    effectiveVisibleHostIds,
    view.projectOrderBy,
    unlistedHostIds
  ])
}
