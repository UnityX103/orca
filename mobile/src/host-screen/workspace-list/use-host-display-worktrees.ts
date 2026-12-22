import { useMemo } from 'react'
import type { Translate } from '../../i18n/mobile-i18n'
import { useHostDescriptor } from '../../host-descriptors/host-descriptor-store'
import { isSshExecutionHost } from '../../host-catalog/host-remote-hosts-preference'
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
import { applyWorktreeRowDisplayState } from '../../worktree/row-presentation/worktree-host-row-identity'
import type { HostScreenState } from '../use-host-screen-state'

/** The desktop's platform: its own report, or the paired descriptor's before that lands. */
export function useResolvedHostPlatform(
  state: HostScreenState,
  hostId: string | undefined
): NodeJS.Platform | null {
  const descriptorPlatform = useHostDescriptor(hostId)?.platform ?? null
  return state.hostPlatform ?? descriptorPlatform
}

export function useHostDisplayWorktrees(
  connState: ConnectionState,
  state: HostScreenState,
  hostPlatform: NodeJS.Platform | null,
  t: Translate,
  excludeRemoteHosts = false
) {
  const { serverWorkspaces } = state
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
  return useMemo(() => {
    // Use live rows only while connected; connecting/handshaking must preserve the cached list too.
    const rawBase = connState === 'connected' ? state.worktrees : state.lastKnownWorktrees
    const base = excludeRemoteHosts
      ? rawBase.filter(
          (row) => !isSshExecutionHost(resolveWorktreeHostId(row, state.repoHostIdByRepoId))
        )
      : rawBase
    const worktrees = applyWorktreeRowDisplayState(
      [...base, ...serverWorkspaces.worktrees],
      state.sleptIds,
      state.optimisticActiveWorktreeIdentity
    )
    const hostContextOf = buildWorktreeHostContextOf(worktrees, {
      repoHostIdByRepoId: state.repoHostIdByRepoId,
      hostLabelById,
      hostPlatform,
      hostHealthById,
      hostHealthLabelById
    })
    return { worktrees, hostContextOf }
  }, [
    connState,
    excludeRemoteHosts,
    state.worktrees,
    state.lastKnownWorktrees,
    serverWorkspaces.worktrees,
    state.sleptIds,
    state.optimisticActiveWorktreeIdentity,
    state.repoHostIdByRepoId,
    hostLabelById,
    hostPlatform,
    hostHealthById,
    hostHealthLabelById
  ])
}
