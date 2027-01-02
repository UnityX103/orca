import { useMemo } from 'react'
import type { Translate } from '../../i18n/mobile-i18n'
import { useHostDescriptor } from '../../host-descriptors/host-descriptor-store'
import { isSshExecutionHost } from '../../host-catalog/host-remote-hosts-preference'
import { useRowDeletes, withoutDeletedRows } from '../../worktree/catalog/row-deletes'
import type { ConnectionState } from '../../transport/connection/connection-state'
import {
  serverHostHealth,
  serverHostHealthLabels
} from '../../worktree/execution-hosts/server-host-health'
import { withServerHosts } from '../../worktree/execution-hosts/server-workspaces'
import {
  buildWorktreeHostContextOf,
  resolveWorktreeHostId
} from '../../worktree/row-presentation/worktree-host-context-labels'
import {
  applyWorktreeRowDisplayState,
  withoutEmptyChatRows
} from '../../worktree/row-presentation/worktree-host-row-identity'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { useHostWorktreeCatalog } from '../catalog/use-host-worktree-catalog'
import type { HostScreenState } from '../use-host-screen-state'
import { shortBranchName } from '../../worktree/row-presentation/worktree-display-name'

/** The desktop's platform: its own report, or the paired descriptor's before that lands. */
export function useResolvedHostPlatform(
  state: HostScreenState,
  hostId: string | undefined
): NodeJS.Platform | null {
  const descriptorPlatform = useHostDescriptor(hostId)?.platform ?? null
  return state.hostPlatform ?? descriptorPlatform
}

// Cached and partial catalog rows can omit text the list and Rename sheet read as strings.
function hostListRows(desktop: readonly Worktree[], servers: readonly Worktree[]): Worktree[] {
  const rows = desktop.concat(servers).filter((row) => !row.idleCompanion)
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (
      typeof row.displayName === 'string' &&
      typeof row.repo === 'string' &&
      (row.displayName || row.repo) &&
      typeof row.branch === 'string' &&
      typeof row.path === 'string'
    ) {
      continue
    }
    const displayName = typeof row.displayName === 'string' ? row.displayName : ''
    const repo = typeof row.repo === 'string' ? row.repo : ''
    const branch = typeof row.branch === 'string' ? row.branch : ''
    rows[i] = {
      ...row,
      displayName: displayName || repo || shortBranchName(branch) || row.worktreeId,
      repo,
      branch,
      path: typeof row.path === 'string' ? row.path : ''
    }
  }
  return rows
}

export function useHostDisplayWorktrees(
  hostId: string | undefined,
  connState: ConnectionState,
  state: HostScreenState,
  hostPlatform: NodeJS.Platform | null,
  t: Translate,
  catalog: Pick<ReturnType<typeof useHostWorktreeCatalog>, 'localChatRows' | 'serverChatRows'>,
  excludeRemoteHosts = false
) {
  const { serverWorkspaces } = state
  const localLive =
    connState === 'connected' && state.catalogError === null ? catalog.localChatRows : null
  const serversLive = connState === 'connected' ? catalog.serverChatRows : null
  const baseHostLabelById = useMemo(
    () =>
      excludeRemoteHosts
        ? new Map([...state.hostLabelById].filter(([id]) => !isSshExecutionHost(id)))
        : state.hostLabelById,
    [excludeRemoteHosts, state.hostLabelById]
  )
  const baseHostHealthById = useMemo(
    () =>
      excludeRemoteHosts
        ? new Map([...state.hostHealthById].filter(([id]) => !isSshExecutionHost(id)))
        : state.hostHealthById,
    [excludeRemoteHosts, state.hostHealthById]
  )
  const hostLabelById = useMemo(
    () => withServerHosts(baseHostLabelById, serverWorkspaces.hosts, (host) => host.label),
    [baseHostLabelById, serverWorkspaces.hosts]
  )
  const hostHealthById = useMemo(
    () => withServerHosts(baseHostHealthById, serverWorkspaces.hosts, serverHostHealth),
    [baseHostHealthById, serverWorkspaces.hosts]
  )
  const hostHealthLabelById = useMemo(
    () => serverHostHealthLabels(serverWorkspaces.hosts, t),
    [serverWorkspaces.hosts, t]
  )
  const deletes = useRowDeletes().get(hostId ?? '')
  return useMemo(() => {
    // Use live rows only while connected; connecting/handshaking must preserve the cached list too.
    const rawBase = connState === 'connected' ? state.worktrees : state.lastKnownWorktrees
    const base = excludeRemoteHosts
      ? rawBase.filter(
          (row) => !isSshExecutionHost(resolveWorktreeHostId(row, state.repoHostIdByRepoId))
        )
      : rawBase
    const servers = serverWorkspaces.worktrees
    const worktrees = applyWorktreeRowDisplayState(
      hostListRows(
        withoutDeletedRows(localLive ?? withoutEmptyChatRows(base), deletes, state.writesSeen),
        withoutDeletedRows(
          serversLive ?? withoutEmptyChatRows(servers),
          deletes,
          serverWorkspaces.writesSeen
        )
      ),
      state.sleptIds,
      state.optimisticActiveWorktreeIdentity
    )
    const hostContextOf = buildWorktreeHostContextOf(
      worktrees,
      {
        repoHostIdByRepoId: state.repoHostIdByRepoId,
        hostLabelById,
        hostPlatform,
        hostHealthById,
        hostHealthLabelById
      },
      t
    )
    return { worktrees, hostContextOf }
  }, [
    connState,
    excludeRemoteHosts,
    localLive,
    serversLive,
    state.worktrees,
    state.lastKnownWorktrees,
    serverWorkspaces.worktrees,
    serverWorkspaces.writesSeen,
    deletes,
    state.writesSeen,
    state.sleptIds,
    state.optimisticActiveWorktreeIdentity,
    state.repoHostIdByRepoId,
    hostLabelById,
    hostPlatform,
    hostHealthById,
    hostHealthLabelById,
    t
  ])
}
