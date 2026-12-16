import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { MOBILE_RELAY_HOSTS_LIST_METHOD } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { hostExcludeRemoteHostsStorageKey } from '../mobile-web-shell/page-storage/page-storage-keys'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { resolveVisibleHostIdsForExclusion } from '../host-screen/workspace-list/use-host-project-catalog'

const storage = vi.hoisted(() => new Map<string, string>())
const failNextWrite = vi.hoisted(() => ({ value: false }))

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: { currentState: 'active' } }))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      if (failNextWrite.value) {
        failNextWrite.value = false
        throw new Error('disk full')
      }
      storage.set(key, value)
    }),
    removeItem: vi.fn(async (key: string) => {
      if (failNextWrite.value) {
        failNextWrite.value = false
        throw new Error('disk full')
      }
      storage.delete(key)
    }),
    multiGet: vi.fn(async (keys: readonly string[]) =>
      keys.map((key) => [key, storage.get(key) ?? null] as const)
    )
  }
}))

const pref = await import('./host-remote-hosts-preference')
const { relayHostsFeed } = await import('../worktree/execution-hosts/relay-hosts-feed')

describe('host excludeRemoteHosts preference and relay feed filtering', () => {
  beforeEach(() => {
    storage.clear()
    failNextWrite.value = false
    pref.resetHostExcludeRemoteHostsForTests()
  })

  it('persists, reloads, rolls back failed writes, and clears on host removal', async () => {
    expect(await pref.loadHostExcludeRemoteHosts('mac-1')).toBe(false)

    await pref.setHostExcludeRemoteHosts('mac-1', true)
    expect(pref.readHostExcludeRemoteHosts('mac-1')).toBe(true)
    expect(storage.get(hostExcludeRemoteHostsStorageKey('mac-1'))).toBe('true')

    pref.resetHostExcludeRemoteHostsForTests()
    expect(await pref.loadHostExcludeRemoteHosts('mac-1')).toBe(true)

    failNextWrite.value = true
    await expect(pref.setHostExcludeRemoteHosts('mac-1', false)).rejects.toThrow('disk full')
    expect(pref.readHostExcludeRemoteHosts('mac-1')).toBe(true)

    await pref.forgetHostExcludeRemoteHosts('mac-1')
    expect(pref.readHostExcludeRemoteHosts('mac-1')).toBe(false)
    expect(storage.has(hostExcludeRemoteHostsStorageKey('mac-1'))).toBe(false)
  })

  it('filters remote servers live on relayHostsFeed while preserving local WSL hosts and getAllSnapshot', async () => {
    const windowsRemote: MobileRelayHost = {
      hostId: 'runtime:win-1',
      label: 'Windows PC',
      health: 'available',
      relay: 'ready'
    }
    const localWsl: MobileRelayHost = {
      hostId: 'runtime:wsl-1',
      label: 'Ubuntu',
      health: 'available',
      relay: 'ready',
      wsl: { distro: 'Ubuntu' }
    }
    const client = createFakeRpcClient()
    client.sendRequest = vi.fn(async (method: string) =>
      method === MOBILE_RELAY_HOSTS_LIST_METHOD
        ? { id: '1', ok: true as const, result: { hosts: [windowsRemote, localWsl] } }
        : { id: '2', ok: false as const, error: { code: 'method_not_found', message: method } }
    )
    pref.registerRpcClientHostId(client, 'mac-1')

    const feed = relayHostsFeed(client)
    const notifications = vi.fn()
    const unsubscribe = feed.subscribe(notifications, false)

    await feed.read()
    expect(feed.getSnapshot()?.map((h) => h.hostId)).toEqual(['runtime:win-1', 'runtime:wsl-1'])
    expect(feed.getAllSnapshot()?.map((h) => h.hostId)).toEqual(['runtime:win-1', 'runtime:wsl-1'])

    notifications.mockClear()
    await pref.setHostExcludeRemoteHosts('mac-1', true)
    expect(notifications).toHaveBeenCalledTimes(1)
    expect(feed.getSnapshot()?.map((h) => h.hostId)).toEqual(['runtime:wsl-1'])
    expect(feed.getAllSnapshot()?.map((h) => h.hostId)).toEqual(['runtime:win-1', 'runtime:wsl-1'])

    notifications.mockClear()
    await pref.setHostExcludeRemoteHosts('mac-1', false)
    expect(notifications).toHaveBeenCalledTimes(1)
    expect(feed.getSnapshot()?.map((h) => h.hostId)).toEqual(['runtime:win-1', 'runtime:wsl-1'])
    unsubscribe()
  })

  it('reacts to bridge shell storage updates inside host-served pages', async () => {
    const windowsRemote: MobileRelayHost = {
      hostId: 'runtime:win-1',
      label: 'Windows PC',
      health: 'available',
      relay: 'ready'
    }
    const key = hostExcludeRemoteHostsStorageKey('mac-bridge')
    let shellStorage: Record<string, string> = {}
    const storageListeners = new Set<() => void>()
    const baseClient = createFakeRpcClient()
    baseClient.sendRequest = vi.fn(async (method: string) =>
      method === MOBILE_RELAY_HOSTS_LIST_METHOD
        ? { id: '1', ok: true as const, result: { hosts: [windowsRemote] } }
        : { id: '2', ok: false as const, error: { code: 'method_not_found', message: method } }
    )
    const bridgeClient = Object.assign(baseClient, {
      getShellSession: () => ({
        host: { id: 'mac-bridge' },
        storage: shellStorage,
        grants: { native: [] as string[] }
      }),
      onStorageUpdate: (listener: () => void) => {
        storageListeners.add(listener)
        return () => storageListeners.delete(listener)
      }
    }) as unknown as RpcClient

    const feed = relayHostsFeed(bridgeClient)
    const notifications = vi.fn()
    const unsubscribe = feed.subscribe(notifications, false)
    await feed.read()
    expect(feed.getSnapshot()?.map((h) => h.hostId)).toEqual(['runtime:win-1'])

    shellStorage = { [key]: 'true' }
    for (const listener of storageListeners) {
      listener()
    }
    expect(feed.getSnapshot()).toEqual([])
    expect(feed.getAllSnapshot()?.map((h) => h.hostId)).toEqual(['runtime:win-1'])
    unsubscribe()
  })

  it('falls back to local and listed WSL hosts if a saved host filter only selected an excluded remote host', () => {
    expect(resolveVisibleHostIdsForExclusion(['runtime:win-1'], [], true)).toEqual(['local'])
    expect(resolveVisibleHostIdsForExclusion(['ssh:box'], ['runtime:wsl-1'], true)).toEqual([
      'local',
      'runtime:wsl-1'
    ])
    expect(resolveVisibleHostIdsForExclusion(['runtime:wsl-1'], ['runtime:wsl-1'], true)).toEqual([
      'runtime:wsl-1'
    ])
    expect(resolveVisibleHostIdsForExclusion(['runtime:win-1'], [], false)).toEqual([
      'runtime:win-1'
    ])
  })

  it('tracks notification exclusion preference and local WSL hosts from relay snapshots', async () => {
    const pref = await import('./host-remote-hosts-preference')
    pref.resetHostExcludeRemoteHostsForTests()

    expect(await pref.readHostExcludeRemoteHostsForNotifications('win-1')).toBe(false)
    await pref.setHostExcludeRemoteHosts('win-1', true)
    expect(await pref.readHostExcludeRemoteHostsForNotifications('win-1')).toBe(true)

    pref.recordHostLocalWslExecutionHostIds('win-1', [
      { hostId: 'runtime:wsl-ubuntu', wsl: { distro: 'Ubuntu' } },
      { hostId: 'runtime:mac-1' }
    ])
    expect(pref.isKnownHostLocalWslExecutionHost('win-1', 'runtime:wsl-ubuntu')).toBe(true)
    expect(pref.isKnownHostLocalWslExecutionHost('win-1', 'runtime:mac-1')).toBe(false)

    await pref.forgetHostExcludeRemoteHosts('win-1')
    expect(await pref.readHostExcludeRemoteHostsForNotifications('win-1')).toBe(false)
    expect(pref.isKnownHostLocalWslExecutionHost('win-1', 'runtime:wsl-ubuntu')).toBe(false)
  })
})
