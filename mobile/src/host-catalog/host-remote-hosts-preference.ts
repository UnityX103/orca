import { useEffect, useSyncExternalStore } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useKeptByKey } from '../hooks/use-kept-by-key'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { hostExcludeRemoteHostsStorageKey } from '../mobile-web-shell/page-storage/page-storage-keys'
import type { BridgeRpcClient } from '../mobile-web-shell/bridge/client-state/bridge-rpc-client-contract'
import { useShellStorage } from '../platform/shell-storage/shell-storage'
import { persistMirrored, readMirroredKeyOrStore } from '../storage/mirrored-storage-keys'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

const clientHostIds = new WeakMap<RpcClient, string>()
const excludedByHost = new Map<string, boolean>()
const localWslExecutionHostsByHost = new Map<string, ReadonlySet<string>>()
const loadedHosts = new Set<string>()
const revisionByHost = new Map<string, number>()
const writeChainByHost = new Map<string, Promise<void>>()
const listeners = new Set<() => void>()

let excludedSnapshot: ReadonlySet<string> = new Set()

function rebuildSnapshot(): void {
  const next = new Set<string>()
  for (const [hostId, excluded] of excludedByHost) {
    if (excluded) {
      next.add(hostId)
    }
  }
  excludedSnapshot = next
}

function emit(): void {
  rebuildSnapshot()
  for (const listener of listeners) {
    listener()
  }
}

function parseStoredFlag(raw: string | null | undefined): boolean {
  return raw === 'true'
}

function isBridgeClient(
  client: RpcClient
): client is RpcClient & Pick<BridgeRpcClient, 'getShellSession' | 'onStorageUpdate'> {
  return (
    'getShellSession' in client &&
    typeof client.getShellSession === 'function' &&
    'onStorageUpdate' in client &&
    typeof client.onStorageUpdate === 'function'
  )
}

/** Whether a relayed host is another machine rather than the desktop's own local WSL distro. */
export function isRelayedRemoteHost(host: Pick<MobileRelayHost, 'wsl'>): boolean {
  return host.wsl === undefined
}

/** Whether an execution host id targets a plain SSH remote host (`ssh:...`). */
export function isSshExecutionHost(hostId: ExecutionHostId | string | null | undefined): boolean {
  return hostId != null && parseExecutionHostId(hostId)?.kind === 'ssh'
}

export function recordHostLocalWslExecutionHostIds(
  hostId: string,
  hosts: readonly Pick<MobileRelayHost, 'hostId' | 'wsl'>[] | null
): void {
  if (!hostId || !hosts) {
    return
  }
  localWslExecutionHostsByHost.set(
    hostId,
    new Set(hosts.filter((host) => !isRelayedRemoteHost(host)).map((host) => host.hostId))
  )
}

export function isKnownHostLocalWslExecutionHost(
  hostId: string,
  executionHost: string | null | undefined
): boolean {
  return Boolean(executionHost && localWslExecutionHostsByHost.get(hostId)?.has(executionHost))
}

export async function readHostExcludeRemoteHostsForNotifications(hostId: string): Promise<boolean> {
  if (!hostId) {
    return false
  }
  try {
    return parseStoredFlag(await readMirroredKeyOrStore(hostExcludeRemoteHostsStorageKey(hostId)))
  } catch {
    return readHostExcludeRemoteHosts(hostId)
  }
}

export function registerRpcClientHostId(client: RpcClient, hostId: string): void {
  clientHostIds.set(client, hostId)
}

export function readRpcClientHostId(client: RpcClient): string | undefined {
  if (isBridgeClient(client)) {
    return client.getShellSession()?.host?.id
  }
  return clientHostIds.get(client)
}

export function readHostExcludeRemoteHostsFromShellStorage(
  hostId: string | undefined,
  storage: Readonly<Record<string, string>> | null | undefined
): boolean {
  return Boolean(
    hostId && storage && parseStoredFlag(storage[hostExcludeRemoteHostsStorageKey(hostId)])
  )
}

export function readHostExcludeRemoteHosts(hostId: string | undefined): boolean {
  return hostId ? excludedByHost.get(hostId) === true : false
}

export function readClientExcludeRemoteHosts(client: RpcClient): boolean {
  if (isBridgeClient(client)) {
    const session = client.getShellSession()
    return readHostExcludeRemoteHostsFromShellStorage(session?.host?.id, session?.storage)
  }
  return readHostExcludeRemoteHosts(clientHostIds.get(client))
}

export async function loadHostExcludeRemoteHosts(hostId: string): Promise<boolean> {
  const startRevision = revisionByHost.get(hostId) ?? 0
  await writeChainByHost.get(hostId)
  if ((revisionByHost.get(hostId) ?? 0) !== startRevision) {
    return excludedByHost.get(hostId) === true
  }
  try {
    const raw = await AsyncStorage.getItem(hostExcludeRemoteHostsStorageKey(hostId))
    if ((revisionByHost.get(hostId) ?? 0) !== startRevision) {
      return excludedByHost.get(hostId) === true
    }
    const excluded = parseStoredFlag(raw)
    loadedHosts.add(hostId)
    if ((excludedByHost.get(hostId) ?? false) !== excluded) {
      excludedByHost.set(hostId, excluded)
      emit()
    } else if (!excludedByHost.has(hostId)) {
      excludedByHost.set(hostId, excluded)
    }
    return excluded
  } catch {
    return excludedByHost.get(hostId) === true
  }
}

export async function hydrateHostExcludeRemoteHosts(hostIds: readonly string[]): Promise<void> {
  const unread = [...new Set(hostIds)].filter((hostId) => hostId && !loadedHosts.has(hostId))
  if (unread.length === 0) {
    return
  }
  const startRevisions = new Map(unread.map((hostId) => [hostId, revisionByHost.get(hostId) ?? 0]))
  await Promise.all(unread.map((hostId) => writeChainByHost.get(hostId)))
  const pending = unread.filter(
    (hostId) => (revisionByHost.get(hostId) ?? 0) === startRevisions.get(hostId)
  )
  if (pending.length === 0) {
    return
  }
  try {
    const pairs = await AsyncStorage.multiGet(pending.map(hostExcludeRemoteHostsStorageKey))
    let changed = false
    pending.forEach((hostId, index) => {
      if ((revisionByHost.get(hostId) ?? 0) !== startRevisions.get(hostId)) {
        return
      }
      const excluded = parseStoredFlag(pairs[index]?.[1])
      loadedHosts.add(hostId)
      if ((excludedByHost.get(hostId) ?? false) !== excluded) {
        excludedByHost.set(hostId, excluded)
        changed = true
      } else if (!excludedByHost.has(hostId)) {
        excludedByHost.set(hostId, excluded)
      }
    })
    if (changed) {
      emit()
    }
  } catch {
    // Keep existing values when AsyncStorage is temporarily unreadable.
  }
}

export async function ensureClientExcludeRemoteHostsLoaded(client: RpcClient): Promise<boolean> {
  if (isBridgeClient(client)) {
    return readClientExcludeRemoteHosts(client)
  }
  const hostId = clientHostIds.get(client)
  if (!hostId) {
    return false
  }
  if (loadedHosts.has(hostId)) {
    return excludedByHost.get(hostId) === true
  }
  return loadHostExcludeRemoteHosts(hostId)
}

export function setHostExcludeRemoteHosts(hostId: string, excluded: boolean): Promise<void> {
  const previous = excludedByHost.get(hostId) === true
  const writeRevision = (revisionByHost.get(hostId) ?? 0) + 1
  revisionByHost.set(hostId, writeRevision)
  loadedHosts.add(hostId)
  if (previous !== excluded || !excludedByHost.has(hostId)) {
    excludedByHost.set(hostId, excluded)
    if (previous !== excluded) {
      emit()
    }
  }
  const key = hostExcludeRemoteHostsStorageKey(hostId)
  const prevChain = writeChainByHost.get(hostId) ?? Promise.resolve()
  const write = prevChain
    .catch(() => undefined)
    .then(() => persistMirrored(key, excluded ? 'true' : null))
    .catch((error: unknown) => {
      if (revisionByHost.get(hostId) === writeRevision) {
        excludedByHost.set(hostId, previous)
        if (previous !== excluded) {
          emit()
        }
      }
      throw error
    })
  const settled = write.catch(() => undefined)
  writeChainByHost.set(hostId, settled)
  void settled.then(() => {
    if (writeChainByHost.get(hostId) === settled) {
      writeChainByHost.delete(hostId)
    }
  })
  return write
}

export async function forgetHostExcludeRemoteHosts(hostId: string): Promise<void> {
  const hadExcluded = excludedByHost.get(hostId) === true
  const nextRevision = (revisionByHost.get(hostId) ?? 0) + 1
  revisionByHost.set(hostId, nextRevision)
  excludedByHost.delete(hostId)
  localWslExecutionHostsByHost.delete(hostId)
  loadedHosts.delete(hostId)
  if (hadExcluded) {
    emit()
  }
  const prevChain = writeChainByHost.get(hostId) ?? Promise.resolve()
  const key = hostExcludeRemoteHostsStorageKey(hostId)
  const cleanup = prevChain
    .catch(() => undefined)
    .then(() => persistMirrored(key, null))
    .catch(() => undefined)
  writeChainByHost.set(hostId, cleanup)
  await cleanup
  if (writeChainByHost.get(hostId) === cleanup) {
    writeChainByHost.delete(hostId)
  }
}

export function subscribeHostExcludeRemoteHosts(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function subscribeClientExcludeRemoteHosts(
  client: RpcClient,
  listener: () => void
): () => void {
  if (isBridgeClient(client)) {
    return client.onStorageUpdate(listener)
  }
  const hostId = clientHostIds.get(client)
  if (hostId && !loadedHosts.has(hostId)) {
    void loadHostExcludeRemoteHosts(hostId)
  }
  return subscribeHostExcludeRemoteHosts(listener)
}

const readExcludedSnapshot = (): ReadonlySet<string> => excludedSnapshot

export function useHostExcludeRemoteHosts(hostId: string | undefined): boolean {
  const shellStorage = useShellStorage()
  const excludedSet = useSyncExternalStore(
    subscribeHostExcludeRemoteHosts,
    readExcludedSnapshot,
    readExcludedSnapshot
  )
  useEffect(() => {
    if (shellStorage === null && hostId && !loadedHosts.has(hostId)) {
      void loadHostExcludeRemoteHosts(hostId)
    }
  }, [shellStorage, hostId])
  if (!hostId) {
    return false
  }
  return shellStorage !== null
    ? readHostExcludeRemoteHostsFromShellStorage(hostId, shellStorage)
    : excludedSet.has(hostId)
}

export function useExcludedRemoteHostIds(hostIds: readonly string[]): ReadonlySet<string> {
  const excludedSet = useSyncExternalStore(
    subscribeHostExcludeRemoteHosts,
    readExcludedSnapshot,
    readExcludedSnapshot
  )
  const keptHostIds = useKeptByKey(hostIds.join('\n'), hostIds)
  useEffect(() => {
    if (keptHostIds.length > 0) {
      void hydrateHostExcludeRemoteHosts(keptHostIds)
    }
  }, [keptHostIds])
  return excludedSet
}

export function resetHostExcludeRemoteHostsForTests(): void {
  excludedByHost.clear()
  localWslExecutionHostsByHost.clear()
  loadedHosts.clear()
  revisionByHost.clear()
  writeChainByHost.clear()
  listeners.clear()
  excludedSnapshot = new Set()
}
