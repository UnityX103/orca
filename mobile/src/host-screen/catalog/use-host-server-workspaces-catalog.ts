import { useEffect, useRef } from 'react'
import { MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { useHostQuery } from '../../query/host-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { relaysToServers } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed, useRelayHosts } from '../../worktree/execution-hosts/relay-hosts-feed'
import {
  listedServerWorkspaces,
  NO_SERVER_WORKSPACES
} from '../../worktree/execution-hosts/server-workspaces'
import { retainLiveSleptWorktreeIdentities } from '../../worktree/row-presentation/worktree-host-row-identity'
import type { HostScreenState } from '../use-host-screen-state'
import type { ServerWorkspacesPollInterval } from './host-list-poll-interval'
import {
  HOST_LIST_TARGET,
  hostServerWorkspacesInput,
  hostServerWorkspacesQuery
} from './host-list-queries'

export function useHostServerWorkspacesCatalog(args: {
  client: RpcClient | null
  hostId: string | undefined
  hostCapabilities: readonly string[]
  hostStatusReadable: boolean
  excludeRemoteHosts: boolean
  subscribed: boolean
  serversPollMs: ServerWorkspacesPollInterval
  state: Pick<HostScreenState, 'setServerWorkspaces' | 'setSleptIds'>
}): void {
  const {
    client,
    hostId,
    hostCapabilities,
    hostStatusReadable,
    excludeRemoteHosts,
    subscribed,
    serversPollMs,
    state
  } = args
  const { setServerWorkspaces, setSleptIds } = state
  const host = { hostId: hostId ?? '', client }
  // An older desktop or shell lists no server rows, rather than rows that could not open.
  const relays = client !== null && relaysToServers(client, hostCapabilities)
  // Until the host's status is read, stored server rows paint and nothing reads them.
  const relaysRuledOut = hostStatusReadable && !relays
  // Held while server rows poll, so a desktop that announces host changes isn't asked for its hosts on every poll.
  const announcesHosts = hostCapabilities.includes(
    MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY
  )
  // Its listing also re-applies server rows when only the servers this phone pairs with change.
  const listedRelayHosts = useRelayHosts(
    subscribed && relays && announcesHosts ? client : null,
    hostCapabilities
  )
  const servers = useHostQuery(
    hostServerWorkspacesQuery,
    host,
    HOST_LIST_TARGET,
    hostServerWorkspacesInput(hostStatusReadable ? hostCapabilities : null),
    { enabled: !!hostId && relays, subscribed, refetchInterval: serversPollMs }
  )

  useEffect(() => {
    if (servers.data && !relaysRuledOut) {
      // The read just refreshed the feed, which knows which servers this phone pairs with directly.
      const listed = client ? relayHostsFeed(client).getSnapshot() : null
      setServerWorkspaces(listedServerWorkspaces(servers.data, listed, excludeRemoteHosts))
      setSleptIds((prev) => retainLiveSleptWorktreeIdentities(prev, servers.data.worktrees, true))
    } else if (!relays) {
      // Also drops a previous host's rows when the sidebar switches to one with none stored.
      setServerWorkspaces(NO_SERVER_WORKSPACES)
    }
    // An unchanged reply keeps its reference, but still confirms which slept rows woke.
  }, [
    client,
    excludeRemoteHosts,
    listedRelayHosts,
    relays,
    relaysRuledOut,
    servers.data,
    servers.dataUpdatedAt,
    setServerWorkspaces,
    setSleptIds
  ])

  const prevExcludeRef = useRef(excludeRemoteHosts)
  const refetchServers = servers.refetch
  useEffect(() => {
    const turnedOff = prevExcludeRef.current && !excludeRemoteHosts
    prevExcludeRef.current = excludeRemoteHosts
    if (turnedOff && relays && subscribed) {
      void refetchServers()
    }
  }, [excludeRemoteHosts, relays, subscribed, refetchServers])
}
