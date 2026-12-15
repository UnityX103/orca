import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useQueries, useQueryClient, type QueryObserverResult } from '@tanstack/react-query'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import {
  isRelayedRemoteHost,
  isSshExecutionHost,
  useExcludedRemoteHostIds
} from '../host-catalog/host-remote-hosts-preference'
import { HOST_LIST_TARGET, NO_HOST_LIST_INPUT } from '../host-screen/catalog/host-list-queries'
import { hostObserverOptions } from '../query/host-query'
import { hostScopeKey } from '../query/host-query-key'
import { useDirectPairingInstallations } from '../host-descriptors/direct-pairing-installations'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { homeWorktreeInfo, type HostWorktreeInfo } from '../worktree/catalog/home-worktree-info'
import {
  homeWorktreeCountsQuery,
  type HomeWorktreeCounts
} from '../worktree/catalog/home-host-worktree-fetch'
import { isWorktreeActive } from '../worktree/workspace-list/workspace-row-filtering'
import { homeWorktreeRead } from './home-worktree-read'
import { pickHomeWslHosts, withWslHostAgents, type HomeWslHostRows } from './home-wsl-host-agents'
import { homeWslHostRowsQuery, homeWslHostsQuery } from './home-wsl-host-queries'

type HomeHost = { hostId: string; client: RpcClient | null }

const EMPTY_EXCLUDED_HOST_IDS: ReadonlySet<string> = new Set()

function withoutSshHomeCounts(data: HomeWorktreeCounts): HomeWorktreeCounts {
  const worktrees = data.catalog?.worktrees
  if (!worktrees) {
    return data
  }
  const sshWorktreeIds = new Set(
    worktrees.filter((row) => isSshExecutionHost(row.hostId)).map((row) => row.worktreeId)
  )
  if (sshWorktreeIds.size === 0) {
    return data
  }
  const localWorktrees = worktrees.filter((row) => !sshWorktreeIds.has(row.worktreeId))
  const unarchived = localWorktrees.filter((row) => row.isArchived !== true)
  const listed = unarchived.filter((row) => row.botHome !== true)
  return {
    ...data,
    totalWorktrees: listed.length,
    activeCount: listed.filter(isWorktreeActive).length,
    agents: data.agents.filter((entry) => !sshWorktreeIds.has(entry.worktreeId)),
    ...(data.unreadWorktreeIds
      ? { unreadWorktreeIds: data.unreadWorktreeIds.filter((id) => !sshWorktreeIds.has(id)) }
      : {}),
    catalog: data.catalog ? { ...data.catalog, worktrees: localWorktrees } : undefined
  }
}

/** Each desktop's own worktree info from its counts read, with its own WSL hosts' agents added. */
export function useHomeWorktreeInfo(
  homeHosts: readonly HomeHost[],
  isLive: (hostId: string, readAt: number) => boolean,
  subscribed: boolean,
  hostStates: Readonly<Record<string, ConnectionState>>,
  excludedRemoteHostIdsProp?: ReadonlySet<string>
): Readonly<Record<string, HostWorktreeInfo>> {
  const homeHostIds = useMemo(() => homeHosts.map((host) => host.hostId), [homeHosts])
  const storedExcludedIds = useExcludedRemoteHostIds(homeHostIds)
  const excludedRemoteHostIds = excludedRemoteHostIdsProp ?? storedExcludedIds
  const countsQueries = useMemo(
    () =>
      homeHosts.map((host) =>
        hostObserverOptions(
          homeWorktreeCountsQuery,
          host.client,
          host.hostId,
          HOST_LIST_TARGET,
          NO_HOST_LIST_INPUT
        )
      ),
    [homeHosts]
  )
  const combineCounts = useCallback(
    (results: QueryObserverResult<HomeWorktreeCounts>[]): Record<string, HostWorktreeInfo> => {
      const byHost: Record<string, HostWorktreeInfo> = {}
      homeHosts.forEach(({ hostId }, at) => {
        const result = results[at]
        if (!result) {
          return
        }
        const rawRead = homeWorktreeRead(result)
        const read =
          rawRead.data && excludedRemoteHostIds?.has(hostId)
            ? { ...rawRead, data: withoutSshHomeCounts(rawRead.data) }
            : rawRead
        const info = homeWorktreeInfo(hostId, read, isLive)
        if (info) {
          byHost[hostId] = info
        }
      })
      return byHost
    },
    [homeHosts, isLive, excludedRemoteHostIds]
  )
  const own = useQueries({ queries: countsQueries, combine: combineCounts, subscribed })
  return useHomeWslAgents(homeHosts, isLive, subscribed, own, hostStates, excludedRemoteHostIds)
}

/** Adds each desktop's WSL hosts' agents, read only while focused and after a row notice; no unwatch. */
export function useHomeWslAgents(
  homeHosts: readonly HomeHost[],
  isLive: (hostId: string, readAt: number) => boolean,
  subscribed: boolean,
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>,
  hostStates: Readonly<Record<string, ConnectionState>>,
  excludedRemoteHostIds?: ReadonlySet<string>
): Readonly<Record<string, HostWorktreeInfo>> {
  const queryClient = useQueryClient()
  const prevExcludedRef = useRef<ReadonlySet<string>>(
    excludedRemoteHostIds ?? EMPTY_EXCLUDED_HOST_IDS
  )
  useEffect(() => {
    const previous = prevExcludedRef.current
    const current = excludedRemoteHostIds ?? EMPTY_EXCLUDED_HOST_IDS
    prevExcludedRef.current = current
    for (const hostId of previous) {
      if (!current.has(hostId)) {
        void queryClient.invalidateQueries({
          queryKey: [...hostScopeKey(hostId), homeWslHostsQuery.family]
        })
      }
    }
  }, [excludedRemoteHostIds, queryClient])
  const hostQueries = useMemo(
    () =>
      homeHosts.map((host) =>
        hostObserverOptions(
          homeWslHostsQuery,
          host.client,
          host.hostId,
          HOST_LIST_TARGET,
          NO_HOST_LIST_INPUT
        )
      ),
    [homeHosts]
  )
  // Only a read on the desktop's current connection lists its hosts.
  const combineHosts = useCallback(
    (results: QueryObserverResult<readonly MobileRelayHost[]>[]) => {
      const byDesktop: Record<string, readonly MobileRelayHost[] | undefined> = {}
      homeHosts.forEach(({ hostId }, at) => {
        const result = results[at]
        const liveHosts =
          result?.data && isLive(hostId, result.dataUpdatedAt) ? result.data : undefined
        byDesktop[hostId] =
          liveHosts && excludedRemoteHostIds?.has(hostId)
            ? liveHosts.filter((host) => !isRelayedRemoteHost(host))
            : liveHosts
      })
      return byDesktop
    },
    [homeHosts, isLive, excludedRemoteHostIds]
  )
  const reads = useQueries({ queries: hostQueries, combine: combineHosts, subscribed })
  const picks = useMemo(
    () =>
      pickHomeWslHosts(
        homeHosts.map((host) => host.hostId),
        reads
      ),
    [homeHosts, reads]
  )
  const rowQueries = useMemo(() => {
    const clients = new Map(homeHosts.map((host) => [host.hostId, host.client]))
    return picks.map((pick) =>
      hostObserverOptions(
        homeWslHostRowsQuery,
        clients.get(pick.desktopHostId) ?? null,
        pick.desktopHostId,
        { exec: pick.host.hostId },
        NO_HOST_LIST_INPUT
      )
    )
  }, [homeHosts, picks])
  const combineRows = useCallback(
    (results: QueryObserverResult<HomeWslHostRows>[]) =>
      picks.map((pick, at) => {
        const result = results[at]
        return result?.data && isLive(pick.desktopHostId, result.dataUpdatedAt)
          ? result.data
          : undefined
      }),
    [picks, isLive]
  )
  const rows = useQueries({ queries: rowQueries, combine: combineRows, subscribed })
  const pairings = useDirectPairingInstallations()
  return useMemo(
    () => withWslHostAgents(worktreeInfo, picks, rows, { pairings, hostStates }),
    [worktreeInfo, picks, rows, pairings, hostStates]
  )
}
