import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  parseDeviceAccessPolicy,
  resolveEffectiveDeviceAccessPolicy,
  resolveInheritedDeviceAccessPolicy,
  type DeviceAccessPolicy
} from '../../../../shared/remote-runtime/pairing/device-access-policy'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { DeviceRegistry } from '../server/pairing/device-registry'
import { allowsDeviceNotification, type DeviceVisibilityRuntime } from './device-visibility-scope'
import {
  createDeviceRpcStreamEmitterWrapper,
  filterDeviceRpcUnaryResult,
  prepareDeviceVisibilityParams
} from './device-rpc-visibility-filter'

function makeRuntime(): DeviceVisibilityRuntime {
  const bots = [
    { id: 'bot-a', name: 'Bot A', folderWorkspaceId: 'folder-bot-a' },
    { id: 'bot-b', name: 'Bot B', folderWorkspaceId: 'folder-bot-b' }
  ]
  const workspaceSets: Record<
    string,
    {
      homeKey: `folder:${string}`
      keys: Set<`folder:${string}` | `worktree:${string}`>
      repoIds: Set<string>
      groupIds: Set<string>
    }
  > = {
    'bot-a': {
      homeKey: 'folder:folder-bot-a',
      keys: new Set(['folder:folder-bot-a', 'worktree:repo-1::wt-bot-a-worker']),
      repoIds: new Set(['repo-1']),
      groupIds: new Set(['group-1'])
    },
    'bot-b': {
      homeKey: 'folder:folder-bot-b',
      keys: new Set(['folder:folder-bot-b']),
      repoIds: new Set(),
      groupIds: new Set()
    }
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only bots.list() read by the visibility scope helper.
    bots: { list: () => bots } as unknown as DeviceVisibilityRuntime['bots'],
    readAgentWorkspaceSet: async (botId: string) => workspaceSets[botId] ?? null
  }
}

describe('device access policy parsing and inheritance', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('normalizes policies and resolves inheritance through forkedFrom with cycle protection', () => {
    const policy = parseDeviceAccessPolicy({
      visibility: { mode: 'restricted', allowedBotIds: ['bot-a', 'bot-a', ''] },
      notifications: { mode: 'exclude', botIds: ['bot-b'], worktreeIds: ['repo-2::wt-main'] }
    })
    expect(policy).toEqual({
      visibility: { mode: 'restricted', allowedBotIds: ['bot-a'] },
      notifications: { mode: 'exclude', botIds: ['bot-b'], worktreeIds: ['repo-2::wt-main'] }
    })
    expect(
      parseDeviceAccessPolicy({ visibility: { mode: 'all' }, notifications: { mode: 'all' } })
    ).toBeUndefined()

    const devices = [
      { deviceId: 'anchor', accessPolicy: policy },
      { deviceId: 'ephemeral-web', forkedFrom: 'anchor' },
      { deviceId: 'cycle-a', forkedFrom: 'cycle-b' },
      { deviceId: 'cycle-b', forkedFrom: 'cycle-a' }
    ]
    expect(resolveEffectiveDeviceAccessPolicy('ephemeral-web', devices)).toEqual(policy)
    expect(resolveEffectiveDeviceAccessPolicy('cycle-a', devices)).toBeUndefined()
  })

  it('persists accessPolicy on DeviceRegistry across reloads and inherits onto ephemeral forks', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-device-policy-'))
    dirs.push(dir)
    const registry = new DeviceRegistry(dir)
    const anchor = registry.addDevice('Family Web', 'runtime')
    const policy: DeviceAccessPolicy = {
      visibility: { mode: 'restricted', allowedBotIds: ['bot-a'] },
      notifications: { mode: 'include', botIds: ['bot-a'] }
    }
    expect(registry.setAccessPolicy(anchor.deviceId, policy)).toBe(true)

    const forked = registry.forkDeviceKey(
      anchor.deviceId,
      Buffer.alloc(32, 7).toString('base64'),
      'Web Browser',
      { ephemeral: true }
    )
    expect(registry.getEffectiveAccessPolicy(forked.deviceId)).toEqual(policy)

    const reloaded = new DeviceRegistry(dir)
    expect(reloaded.getEffectiveAccessPolicy(anchor.deviceId)).toEqual(policy)
    expect(reloaded.setAccessPolicy(anchor.deviceId, null)).toBe(true)
    expect(reloaded.getEffectiveAccessPolicy(anchor.deviceId)).toBeUndefined()
  })

  it('preserves child explicit default overrides across registry reload and restores inheritance on clear', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-device-policy-child-'))
    dirs.push(dir)
    const registry = new DeviceRegistry(dir)
    const parent = registry.addDevice('Parent Phone', 'mobile')
    const parentPolicy: DeviceAccessPolicy = {
      visibility: { mode: 'restricted', allowedBotIds: ['bot-a'] },
      notifications: { mode: 'include', botIds: ['bot-a'] },
      excludeRemoteHosts: true
    }
    expect(registry.setAccessPolicy(parent.deviceId, parentPolicy)).toBe(true)

    const child = registry.forkDeviceKey(
      parent.deviceId,
      Buffer.alloc(32, 9).toString('base64'),
      'Child Phone',
      { ephemeral: false }
    )
    // Child explicitly turns off excludeRemoteHosts while inheriting parent visibility & notifications.
    expect(registry.setAccessPolicy(child.deviceId, { excludeRemoteHosts: false })).toBe(true)

    const reloaded = new DeviceRegistry(dir)
    expect(reloaded.getDevice(child.deviceId)?.accessPolicy).toEqual({ excludeRemoteHosts: false })
    expect(reloaded.getInheritedAccessPolicy(child.deviceId)).toEqual(parentPolicy)
    expect(reloaded.getEffectiveAccessPolicy(child.deviceId)).toEqual({
      visibility: { mode: 'restricted', allowedBotIds: ['bot-a'] },
      notifications: { mode: 'include', botIds: ['bot-a'] }
    })

    // Clearing the child override restores full parent inheritance including excludeRemoteHosts: true.
    expect(reloaded.setAccessPolicy(child.deviceId, null)).toBe(true)
    const reloadedAfterClear = new DeviceRegistry(dir)
    expect(reloadedAfterClear.getDevice(child.deviceId)?.accessPolicy).toBeUndefined()
    expect(reloadedAfterClear.getEffectiveAccessPolicy(child.deviceId)).toEqual(parentPolicy)

    // Top-level device with all defaults still normalizes to undefined.
    const top = reloadedAfterClear.addDevice('Plain Device', 'mobile')
    expect(
      reloadedAfterClear.setAccessPolicy(top.deviceId, {
        visibility: { mode: 'all' },
        notifications: { mode: 'all' },
        excludeRemoteHosts: false
      })
    ).toBe(true)
    expect(reloadedAfterClear.getDevice(top.deviceId)?.accessPolicy).toBeUndefined()
    expect(
      resolveInheritedDeviceAccessPolicy(top.deviceId, reloadedAfterClear.listDevices())
    ).toBeUndefined()
  })
})

describe('device RPC visibility filtering', () => {
  it('hides non-allowed bots, repos, worktrees, folders, agents, terminals, tabs, and sidebar rows', async () => {
    const runtime = makeRuntime()
    const policy: DeviceAccessPolicy = {
      visibility: { mode: 'restricted', allowedBotIds: ['bot-a'] }
    }

    expect(
      prepareDeviceVisibilityParams(
        'worktree.ps',
        { limit: 10, afterSnapshotId: 'snap-1', acceptRowDelta: true },
        policy
      )
    ).toEqual({ limit: Number.MAX_SAFE_INTEGER })

    const botsResult = await filterDeviceRpcUnaryResult(
      runtime,
      'bots.list',
      {
        bots: [{ id: 'bot-a' }, { id: 'bot-b' }],
        waits: { 'bot-a': [], 'bot-b': [] }
      },
      policy
    )
    expect(botsResult).toEqual({ bots: [{ id: 'bot-a' }], waits: { 'bot-a': [] } })

    const repoResult = await filterDeviceRpcUnaryResult(
      runtime,
      'repo.list',
      {
        repos: [{ id: 'repo-1' }, { id: 'repo-2' }],
        repoIconIds: { 'repo-1': 'i1', 'repo-2': 'i2' }
      },
      policy
    )
    expect(repoResult).toEqual({ repos: [{ id: 'repo-1' }], repoIconIds: { 'repo-1': 'i1' } })

    const psResult = await filterDeviceRpcUnaryResult(
      runtime,
      'worktree.ps',
      {
        worktrees: [
          { worktreeId: 'folder:folder-bot-a' },
          { worktreeId: 'repo-1::wt-bot-a-worker' },
          { worktreeId: 'folder:folder-bot-b' },
          { worktreeId: 'repo-2::wt-secret' }
        ],
        totalCount: 4,
        truncated: false
      },
      policy,
      { limit: 10 }
    )
    expect(psResult).toEqual({
      worktrees: [{ worktreeId: 'folder:folder-bot-a' }, { worktreeId: 'repo-1::wt-bot-a-worker' }],
      totalCount: 2,
      truncated: false
    })

    const foldersResult = await filterDeviceRpcUnaryResult(
      runtime,
      'folderWorkspace.list',
      { folderWorkspaces: [{ id: 'folder-bot-a' }, { id: 'folder-bot-b' }, { id: 'private-dir' }] },
      policy
    )
    expect(foldersResult).toEqual({ folderWorkspaces: [{ id: 'folder-bot-a' }] })

    const agentsResult = await filterDeviceRpcUnaryResult(
      runtime,
      'agent.list',
      {
        agents: [
          { id: 'a1', worktreeId: 'repo-1::wt-bot-a-worker' },
          { id: 'a2', worktreeId: 'repo-2::wt-secret' }
        ]
      },
      policy
    )
    expect(agentsResult).toEqual({ agents: [{ id: 'a1', worktreeId: 'repo-1::wt-bot-a-worker' }] })

    const rowsResult = await filterDeviceRpcUnaryResult(
      runtime,
      'sidebarInputs.workspaceRows',
      {
        rows: {
          'folder:folder-bot-a': { label: 'A' },
          'folder:private-dir': { label: 'Private' }
        }
      },
      policy
    )
    expect(rowsResult).toEqual({ rows: { 'folder:folder-bot-a': { label: 'A' } } })
  })

  it('filters streaming tabs, layout, client events, and notifications', async () => {
    const runtime = makeRuntime()
    const policy: DeviceAccessPolicy = {
      visibility: { mode: 'restricted', allowedBotIds: ['bot-a'] }
    }

    const tabFilter = await createDeviceRpcStreamEmitterWrapper(
      runtime,
      'session.tabs.subscribeAll',
      policy
    )
    expect(tabFilter).not.toBeNull()
    expect(
      tabFilter?.({
        type: 'census',
        snapshots: [{ worktree: 'folder:folder-bot-a' }, { worktree: 'repo-2::wt-secret' }]
      })
    ).toEqual({ type: 'census', snapshots: [{ worktree: 'folder:folder-bot-a' }] })
    expect(tabFilter?.({ type: 'updated', worktree: 'repo-2::wt-secret' })).toBeNull()
    expect(tabFilter?.({ type: 'updated', worktree: 'repo-1::wt-bot-a-worker' })).toEqual({
      type: 'updated',
      worktree: 'repo-1::wt-bot-a-worker'
    })

    const clientEventFilter = await createDeviceRpcStreamEmitterWrapper(
      runtime,
      'runtime.clientEvents.subscribe',
      policy
    )
    expect(clientEventFilter?.({ type: 'settingsChanged' })).toBeNull()
    expect(clientEventFilter?.({ type: 'botsChanged', botIds: ['bot-a', 'bot-b'] })).toEqual({
      type: 'botsChanged',
      botIds: ['bot-a']
    })
    expect(clientEventFilter?.({ type: 'botsChanged', botIds: ['bot-b'] })).toBeNull()
  })
})

describe('per-device notification filtering', () => {
  it('enforces whitelist, blacklist, and restricted-device boundaries', async () => {
    const runtime = makeRuntime()
    const botAEvent = { worktreeId: folderWorkspaceKey('folder-bot-a') }
    const botBEvent = { worktreeId: folderWorkspaceKey('folder-bot-b') }
    const regularWorktreeEvent = { worktreeId: 'repo-2::wt-main' }

    const includePolicy: DeviceAccessPolicy = {
      notifications: { mode: 'include', botIds: ['bot-a'], worktreeIds: ['repo-2::wt-main'] }
    }
    expect(allowsDeviceNotification(includePolicy, botAEvent, runtime)).toBe(true)
    expect(allowsDeviceNotification(includePolicy, botBEvent, runtime)).toBe(false)
    expect(allowsDeviceNotification(includePolicy, regularWorktreeEvent, runtime)).toBe(true)

    const excludePolicy: DeviceAccessPolicy = {
      notifications: { mode: 'exclude', botIds: ['bot-b'] }
    }
    expect(allowsDeviceNotification(excludePolicy, botAEvent, runtime)).toBe(true)
    expect(allowsDeviceNotification(excludePolicy, botBEvent, runtime)).toBe(false)
    expect(allowsDeviceNotification(excludePolicy, regularWorktreeEvent, runtime)).toBe(true)

    const restrictedPolicy: DeviceAccessPolicy = {
      visibility: { mode: 'restricted', allowedBotIds: ['bot-a'] }
    }
    expect(allowsDeviceNotification(restrictedPolicy, botAEvent, runtime)).toBe(true)
    expect(allowsDeviceNotification(restrictedPolicy, botBEvent, runtime)).toBe(false)
    expect(allowsDeviceNotification(restrictedPolicy, regularWorktreeEvent, runtime)).toBe(false)

    const notifStreamFilter = await createDeviceRpcStreamEmitterWrapper(
      runtime,
      'notifications.subscribe',
      includePolicy
    )
    expect(notifStreamFilter?.({ type: 'ready', subscriptionId: 's1' })).toEqual({
      type: 'ready',
      subscriptionId: 's1'
    })
    expect(
      notifStreamFilter?.({ type: 'notification', worktreeId: folderWorkspaceKey('folder-bot-a') })
    ).not.toBeNull()
    expect(
      notifStreamFilter?.({ type: 'notification', worktreeId: folderWorkspaceKey('folder-bot-b') })
    ).toBeNull()

    const missed = await filterDeviceRpcUnaryResult(
      runtime,
      'notifications.getMissedSince',
      {
        epoch: 'e1',
        notifications: [
          { type: 'notification', worktreeId: folderWorkspaceKey('folder-bot-a') },
          { type: 'notification', worktreeId: folderWorkspaceKey('folder-bot-b') }
        ]
      },
      includePolicy
    )
    expect(missed).toEqual({
      epoch: 'e1',
      notifications: [{ type: 'notification', worktreeId: folderWorkspaceKey('folder-bot-a') }]
    })
  })
})
