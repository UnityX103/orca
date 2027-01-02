import { useCallback, useEffect, useMemo, useRef } from 'react'
import { hashKey, useQueries, useQueryClient } from '@tanstack/react-query'
import type { QueryClient, QueryObserverResult } from '@tanstack/react-query'
import {
  isRelayedRemoteHost,
  isSshExecutionHost,
  useExcludedRemoteHostIds
} from '../host-catalog/host-remote-hosts-preference'
import { HOST_LIST_TARGET, NO_HOST_LIST_INPUT } from '../host-screen/catalog/host-list-queries'
import { hostObserverOptions } from '../query/host-query'
import { hostScopeKey, type HostQueryKey } from '../query/host-query-key'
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
import { withoutEmptyChatRows } from '../worktree/row-presentation/worktree-host-row-identity'
import {
  pickHomeWslHosts,
  withWslHostAgents,
  type HomeWslHostList,
  type HomeWslHostRows,
  type HomeWslHostPick
} from './home-wsl-host-agents'
import { homeWslHostRowsQuery, homeWslHostsQuery } from './home-wsl-host-queries'

const previousKeys = new WeakMap<QueryClient, Map<string, HostQueryKey>>()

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
function useHomeWslAgents(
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
    (results: QueryObserverResult<HomeWslHostList>[]) => {
      const byDesktop: Record<string, HomeWslHostList | undefined> = {}
      homeHosts.forEach(({ hostId }, at) => {
        const result = results[at]
        const liveHosts =
          result?.data && isLive(hostId, result.dataUpdatedAt) ? result.data : undefined
        byDesktop[hostId] =
          liveHosts && excludedRemoteHostIds?.has(hostId)
            ? {
                ...liveHosts,
                available: liveHosts.available.filter((host) => !isRelayedRemoteHost(host))
              }
            : liveHosts
      })
      return byDesktop
    },
    [homeHosts, isLive, excludedRemoteHostIds]
  )
  const reads = useQueries({ queries: hostQueries, combine: combineHosts, subscribed })
  const withStores = useMemo(() => {
    let merged: Record<string, HostWorktreeInfo> | undefined
    for (const [hostId, read] of Object.entries(reads)) {
      const info = worktreeInfo[hostId]
      if (read?.hasRoster && info?.rows) {
        if (!merged) {
          merged = { ...worktreeInfo }
        }
        merged[hostId] = { ...info, lineageStores: read.stores }
      }
    }
    return merged ?? worktreeInfo
  }, [worktreeInfo, reads])
  const picks = useMemo(
    () =>
      pickHomeWslHosts(
        homeHosts.map((host) => host.hostId),
        reads
      ),
    [homeHosts, reads]
  )
  const cache = useQueryClient()
  const rowQueries = useMemo(() => {
    const clients = new Map(homeHosts.map((host) => [host.hostId, host.client]))
    const previous = previousKeys.get(cache)
    function params({ desktopHostId, host }: HomeWslHostPick) {
      if (!host.wsl) {
        return NO_HOST_LIST_INPUT
      }
      const wslInstall = host.installationId ?? null
      const prior = previous?.get(hashKey([desktopHostId, host.hostId, wslInstall]))
      const rows = prior?.[4].runtime === null && cache.getQueryData<HomeWslHostRows>(prior)
      if (prior && typeof rows === 'object' && rows.runtimeId === host.runtimeId) {
        return prior[4]
      }
      return { wslInstall, runtime: host.runtimeId ?? prior?.[4].runtime ?? null }
    }
    return picks.map((pick) =>
      hostObserverOptions(
        homeWslHostRowsQuery,
        clients.get(pick.desktopHostId) ?? null,
        pick.desktopHostId,
        { exec: pick.host.hostId },
        params(pick)
      )
    )
  }, [homeHosts, picks, cache])
  const combineRows = useCallback(
    (results: QueryObserverResult<HomeWslHostRows>[]) =>
      picks.map((pick, at) => {
        const result = results[at]
        if (!result?.data || !isLive(pick.desktopHostId, result.dataUpdatedAt)) {
          return undefined
        }
        const data = result.data
        const icons = reads[pick.desktopHostId]?.hasRoster && pick.host.sleepAwareEmptyChats
        if (typeof data === 'string' || (!result.isError && icons)) {
          return data
        }
        const worktrees = withoutEmptyChatRows(data.worktrees)
        return worktrees === data.worktrees ? data : { ...data, worktrees }
      }),
    [picks, isLive, reads]
  )
  const rows = useQueries({ queries: rowQueries, combine: combineRows, subscribed })
  // WSL rows stay fresh indefinitely. Retire them when the host disappears or restarts.
  useEffect(() => {
    const current = new Map<string, HostQueryKey>()
    for (const { queryKey: key } of rowQueries) {
      if ('wslInstall' in key[4]) {
        current.set(hashKey([key[1], key[3].exec, key[4].wslInstall]), key)
      }
    }
    for (const [id, key] of previousKeys.get(cache) ?? []) {
      if (!reads[key[1]] && cache.getQueryState(key)) {
        current.set(id, key)
      } else if (current.get(id)?.[4].runtime !== key[4].runtime) {
        cache.removeQueries({ queryKey: key, exact: true })
      }
    }
    previousKeys.set(cache, current)
  }, [cache, rowQueries, reads])
  const pairings = useDirectPairingInstallations()
  return useMemo(
    () => withWslHostAgents(withStores, picks, rows, { pairings, hostStates }),
    [withStores, picks, rows, pairings, hostStates]
  )
}
