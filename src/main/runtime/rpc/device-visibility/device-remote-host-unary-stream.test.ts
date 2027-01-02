import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DeviceAccessPolicy } from '../../../../shared/remote-runtime/pairing/device-access-policy'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { holdPairedServerAsk } from '../../orchestration/db/federation/paired-server-asks-store'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { listedBotsFacts } from '../methods/bots/roster/list-facts'
import { createDeviceRpcStreamEmitAdapter } from './device-rpc-dispatch-policy'
import {
  filterDeviceRpcUnaryResult,
  prepareDeviceVisibilityParams
} from './device-rpc-visibility-filter'
import type { DeviceVisibilityRuntime } from './device-visibility-scope'

function makeBaseRuntime(): DeviceVisibilityRuntime {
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
      groupIds: new Set(['group-child'])
    },
    'bot-b': {
      homeKey: 'folder:folder-bot-b',
      keys: new Set(['folder:folder-bot-b', 'worktree:repo-2::wt-bot-b-worker']),
      repoIds: new Set(['repo-2']),
      groupIds: new Set(['group-other'])
    }
  }
  return {
    bots: { list: () => bots } as unknown as DeviceVisibilityRuntime['bots'],
    readAgentWorkspaceSet: async (botId: string) => workspaceSets[botId] ?? null
  }
}

describe('excludeRemoteHosts unary, pagination, pre-aggregation, and stateless WSL stream invariants', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function makeStoreRuntime() {
    const base = makeBaseRuntime()
    const settingsState = {
      activeRuntimeEnvironmentId: 'remote-mac',
      defaultWorktreeHostId: 'ssh:box-1' as const,
      hostSettingOverrides: {
        local: { displayLabel: 'This Mac' },
        'runtime:wsl-own': { displayLabel: 'WSL' },
        'runtime:remote-mac': { displayLabel: 'Other Mac' },
        'ssh:box-1': { displayLabel: 'SSH Box' }
      }
    }
    const uiState = {
      workspaceHostScope: 'ssh:box-1',
      visibleWorkspaceHostIds: ['ssh:box-1', 'runtime:remote-mac'],
      workspaceHostOrder: ['local', 'ssh:box-1', 'runtime:wsl-own', 'runtime:remote-mac'],
      manualRepoOrder: ['repo-1', 'repo-ssh'],
      filterRepoIds: ['repo-1', 'repo-ssh'],
      notificationsMutedByWorktree: {
        'repo-1::wt-local': true,
        'repo-ssh::wt-ssh': true
      }
    }
    const store = {
      getRepos: () => [
        { id: 'repo-1', executionHostId: 'local', connectionId: null },
        { id: 'repo-ssh', executionHostId: 'ssh:box-1', connectionId: 'box-1' }
      ],
      getFolderWorkspaces: () => [
        { id: 'folder-bot-a', executionHostId: 'local' },
        { id: 'folder-ssh', executionHostId: 'ssh:box-1' }
      ],
      getProjectHostSetups: () => [
        { id: 'setup-local', projectId: 'proj-local', hostId: 'local', repoId: 'repo-1' },
        { id: 'setup-ssh', projectId: 'proj-ssh', hostId: 'ssh:box-1', repoId: 'repo-ssh' }
      ],
      getProjects: () => [
        { id: 'proj-local', sourceRepoIds: ['repo-1'] },
        { id: 'proj-ssh', sourceRepoIds: ['repo-ssh'] }
      ],
      getSettings: () => settingsState,
      getUI: () => uiState
    }
    return {
      runtime: {
        ...base,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only store methods exercised by filter.
        requireStore: () =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
          store as unknown as ReturnType<NonNullable<DeviceVisibilityRuntime['requireStore']>>
      },
      settingsState,
      uiState
    }
  }

  it('restores default 200 cap on 201 allowed items, enforces combined limit=1, and syncs terminal.list layouts/revisions', async () => {
    const { runtime } = makeStoreRuntime()
    const combinedPolicy: DeviceAccessPolicy = {
      excludeRemoteHosts: true,
      visibility: { mode: 'restricted', allowedBotIds: ['bot-a'] }
    }
    expect(prepareDeviceVisibilityParams('worktree.ps', {}, combinedPolicy)).toEqual({
      limit: Number.MAX_SAFE_INTEGER
    })

    const combinedPs = await filterDeviceRpcUnaryResult(
      runtime,
      'worktree.ps',
      {
        worktrees: [
          { worktreeId: 'repo-ssh::wt-1', executionHostId: 'ssh:box-1' },
          { worktreeId: folderWorkspaceKey('folder-bot-b'), executionHostId: 'local' },
          { worktreeId: 'repo-1::wt-bot-a-worker', executionHostId: 'local' },
          { worktreeId: folderWorkspaceKey('folder-bot-a'), executionHostId: 'local' }
        ],
        hostScope: {
          hostIds: ['local', 'ssh:box-1', 'runtime:remote-mac', 'runtime:wsl-own'],
          omittedHostIds: ['ssh:box-1']
        },
        totalCount: 4,
        truncated: false
      },
      combinedPolicy,
      { limit: 1 },
      { isOwnWslHost: async (id) => id === 'wsl-own' }
    )
    expect(combinedPs).toEqual({
      worktrees: [{ worktreeId: 'repo-1::wt-bot-a-worker', executionHostId: 'local' }],
      hostScope: { hostIds: ['local', 'runtime:wsl-own'], omittedHostIds: [] },
      totalCount: 2,
      truncated: true
    })

    const excludeOnly: DeviceAccessPolicy = { excludeRemoteHosts: true }
    const makeLayout = (worktreeId: string, worktreePath: string, handle: string) => ({
      worktreeId,
      worktreePath,
      root: {
        type: 'group',
        groupId: null,
        activeTabId: `t-${handle}`,
        tabs: [
          {
            tabId: `t-${handle}`,
            title: null,
            activeLeafId: `l-${handle}`,
            panes: {
              type: 'terminal',
              handle,
              tabId: `t-${handle}`,
              leafId: `l-${handle}`,
              title: null,
              connected: true,
              active: true
            }
          }
        ]
      }
    })
    const manyTerminals = [
      {
        handle: 'h-ssh',
        ptyId: 'pty-ssh',
        worktreeId: 'repo-ssh::wt-ssh',
        executionHostId: 'ssh:box-1'
      },
      ...Array.from({ length: 201 }, (_, i) => ({
        handle: `h-${i}`,
        ptyId: `pty-${i}`,
        worktreeId: `repo-1::wt-${i}`,
        executionHostId: 'local'
      }))
    ]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
    const termResult = (await filterDeviceRpcUnaryResult(
      runtime,
      'terminal.list',
      {
        terminals: manyTerminals,
        visualLayouts: [
          makeLayout('repo-ssh::wt-ssh', '/ssh', 'h-ssh'),
          makeLayout('repo-1::wt-0', '/local/0', 'h-0'),
          makeLayout('repo-1::wt-200', '/local/200', 'h-200')
        ],
        topologyRevisions: {
          'repo-ssh::wt-ssh': 9,
          'repo-1::wt-0': 1,
          'repo-1::wt-200': 2
        },
        totalCount: 202,
        truncated: false
      },
      excludeOnly,
      {}
    )) as {
      terminals: unknown[]
      visualLayouts: { worktreeId: string }[]
      topologyRevisions: Record<string, number>
      totalCount: number
      truncated: boolean
    }
    expect(termResult.terminals).toHaveLength(200)
    expect(termResult.totalCount).toBe(201)
    expect(termResult.truncated).toBe(true)
    expect(termResult.visualLayouts.map((v) => v.worktreeId)).toEqual(['repo-1::wt-0'])
    expect(termResult.topologyRevisions).toEqual({ 'repo-1::wt-0': 1 })
  })

  it('filters all remote-host unary interfaces, pre-aggregates bots.list waits, and keeps settings/ui read-only', async () => {
    const { runtime, settingsState, uiState } = makeStoreRuntime()
    const isOwnWslHost = async (id: string) => id === 'wsl-own'
    const policy: DeviceAccessPolicy = { excludeRemoteHosts: true }

    expect(
      await filterDeviceRpcUnaryResult(
        runtime,
        'mobileRelay.hosts.list',
        {
          hosts: [
            { hostId: 'runtime:wsl-own', wsl: { distro: 'Ubuntu' } },
            { hostId: 'runtime:remote-mac' }
          ]
        },
        policy,
        undefined,
        { isOwnWslHost }
      )
    ).toEqual({ hosts: [{ hostId: 'runtime:wsl-own', wsl: { distro: 'Ubuntu' } }] })

    expect(
      await filterDeviceRpcUnaryResult(
        runtime,
        'mobileRelay.hosts.worktrees',
        { worktrees: [{ worktreeId: 'wt' }] },
        policy,
        { hostId: 'runtime:remote-mac' },
        { isOwnWslHost }
      )
    ).toEqual({ worktrees: null })

    expect(
      await filterDeviceRpcUnaryResult(
        runtime,
        'project.list',
        {
          projects: [
            { id: 'proj-local', sourceRepoIds: ['repo-1', 'repo-ssh'] },
            { id: 'proj-ssh', sourceRepoIds: ['repo-ssh'] }
          ]
        },
        policy,
        undefined,
        { isOwnWslHost }
      )
    ).toEqual({ projects: [{ id: 'proj-local', sourceRepoIds: ['repo-1'] }] })

    expect(
      await filterDeviceRpcUnaryResult(
        runtime,
        'projectHostSetup.list',
        {
          setups: [
            { id: 'setup-local', projectId: 'proj-local', hostId: 'local', repoId: 'repo-1' },
            { id: 'setup-ssh', projectId: 'proj-ssh', hostId: 'ssh:box-1', repoId: 'repo-ssh' }
          ]
        },
        policy,
        undefined,
        { isOwnWslHost }
      )
    ).toEqual({
      setups: [{ id: 'setup-local', projectId: 'proj-local', hostId: 'local', repoId: 'repo-1' }]
    })

    expect(
      await filterDeviceRpcUnaryResult(
        runtime,
        'automation.list',
        {
          automations: [
            { id: 'auto-local', executionTargetType: 'local', projectId: 'repo-1' },
            { id: 'auto-ssh', executionTargetType: 'ssh', projectId: 'repo-ssh' }
          ],
          firedWaits: ['auto-local', 'auto-ssh']
        },
        policy,
        {},
        { isOwnWslHost }
      )
    ).toEqual({
      automations: [{ id: 'auto-local', executionTargetType: 'local', projectId: 'repo-1' }],
      firedWaits: ['auto-local']
    })

    expect(
      await filterDeviceRpcUnaryResult(
        runtime,
        'pairedServerAsks.list',
        {
          cards: [
            { messageId: 'm-wsl', environmentId: 'wsl-own' },
            { messageId: 'm-remote', environmentId: 'remote-mac' }
          ]
        },
        policy,
        {},
        { isOwnWslHost }
      )
    ).toEqual({ cards: [{ messageId: 'm-wsl', environmentId: 'wsl-own' }] })

    expect(
      await filterDeviceRpcUnaryResult(
        runtime,
        'bots.groups.list',
        {
          groups: [
            {
              id: 'g1',
              name: 'Ops',
              members: [
                { botId: 'bot-a', sessionId: 'sess-a' },
                { botId: 'bot-b', sessionId: 'sess-b' }
              ],
              remoteMembers: [
                {
                  environmentId: 'remote-mac',
                  botId: 'bot-remote',
                  chatSessionId: 'sess-remote',
                  computer: 'Studio',
                  joinedAfter: 0,
                  name: 'Remote',
                  avatar: null,
                  agent: 'codex'
                }
              ],
              formerSessionIds: ['sess-old'],
              threads: [
                {
                  id: 't1',
                  createdAt: 1,
                  members: [
                    { botId: 'bot-a', sessionId: 'sess-ta' },
                    { botId: 'bot-b', sessionId: 'sess-tb' }
                  ],
                  formerSessionIds: ['sess-t-old']
                },
                {
                  id: 't2',
                  createdAt: 2,
                  members: [{ botId: 'bot-b', sessionId: 'sess-tb2' }]
                }
              ],
              replyMode: { kind: 'bot', botId: 'bot-b' }
            },
            { id: 'g2', name: 'Hidden', members: [{ botId: 'bot-b', sessionId: 'sess-b2' }] }
          ]
        },
        { visibility: { mode: 'restricted', allowedBotIds: ['bot-a'] } }
      )
    ).toEqual({
      groups: [
        {
          id: 'g1',
          name: 'Ops',
          members: [{ botId: 'bot-a', sessionId: 'sess-a' }],
          remoteMembers: [],
          formerSessionIds: [],
          threads: [
            {
              id: 't1',
              createdAt: 1,
              members: [{ botId: 'bot-a', sessionId: 'sess-ta' }],
              formerSessionIds: []
            }
          ],
          replyMode: { kind: 'mentions' }
        }
      ]
    })

    expect(
      await filterDeviceRpcUnaryResult(
        runtime,
        'agent.list',
        {
          agents: [
            { id: 'a-local', worktreeId: 'repo-1::wt-1', executionHostId: 'local' },
            { id: 'a-ssh', worktreeId: 'repo-ssh::wt-2', executionHostId: 'ssh:box-1' }
          ],
          hostScope: { hostIds: ['local', 'ssh:box-1'], omittedHostIds: ['runtime:remote-mac'] }
        },
        policy,
        undefined,
        { isOwnWslHost }
      )
    ).toEqual({
      agents: [{ id: 'a-local', worktreeId: 'repo-1::wt-1', executionHostId: 'local' }],
      hostScope: { hostIds: ['local'], omittedHostIds: [] }
    })

    const projectedSettings = await filterDeviceRpcUnaryResult(
      runtime,
      'settings.update',
      {
        settings: {
          ...settingsState,
          trackerAccountHost: 'runtime:remote-mac'
        }
      },
      policy,
      undefined,
      { isOwnWslHost }
    )
    expect(projectedSettings).toEqual({
      settings: {
        activeRuntimeEnvironmentId: null,
        defaultWorktreeHostId: 'local',
        trackerAccountHost: null,
        hostSettingOverrides: {
          local: { displayLabel: 'This Mac' },
          'runtime:wsl-own': { displayLabel: 'WSL' }
        }
      }
    })
    expect(settingsState.activeRuntimeEnvironmentId).toBe('remote-mac')

    const projectedUi = await filterDeviceRpcUnaryResult(
      runtime,
      'ui.get',
      { ui: { ...uiState } },
      policy,
      undefined,
      { isOwnWslHost }
    )
    expect(projectedUi).toEqual({
      ui: {
        workspaceHostScope: 'all',
        visibleWorkspaceHostIds: null,
        workspaceHostOrder: ['local', 'runtime:wsl-own'],
        manualRepoOrder: ['repo-1'],
        filterRepoIds: ['repo-1'],
        notificationsMutedByWorktree: { 'repo-1::wt-local': true }
      }
    })
    expect(uiState.workspaceHostScope).toBe('ssh:box-1')

    const db = new OrchestrationDb(':memory:')
    try {
      holdPairedServerAsk(db, {
        message_id: 'ask-wsl',
        server_key: 'sk-wsl',
        environment_id: 'wsl-own',
        bot_id: 'bot-a',
        conversation_id: 'c1',
        root_session: '',
        payload: '{}',
        state: 'card'
      })
      holdPairedServerAsk(db, {
        message_id: 'ask-remote',
        server_key: 'sk-remote',
        environment_id: 'remote-mac',
        bot_id: 'bot-b',
        conversation_id: 'c2',
        root_session: '',
        payload: '{}',
        state: 'card'
      })
      const facts = await listedBotsFacts(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime double for listedBotsFacts.
        {
          ...runtime,
          parts: {
            host: { requireStore: runtime.requireStore },
            orchestration: { getExistingOrchestrationDb: () => db },
            bots: { botItems: { needsYouCounts: async () => null } },
            commands: {
              automations: {
                listForScope: () => ({
                  automations: [
                    {
                      id: 'wait-local',
                      name: 'Local wait',
                      once: { by: 4_102_444_800_000 },
                      enabled: true,
                      bot: { botId: 'bot-a', runsIn: 'home' },
                      executionTargetType: 'local',
                      projectId: 'repo-1',
                      workspaceId: null
                    },
                    {
                      id: 'wait-ssh',
                      name: 'SSH wait',
                      once: { by: 4_102_444_800_000 },
                      enabled: true,
                      bot: { botId: 'bot-a', runsIn: 'home' },
                      executionTargetType: 'ssh',
                      projectId: 'repo-ssh',
                      workspaceId: null
                    }
                  ]
                }),
                listRunsByAutomation: () => new Map()
              }
            }
          }
        } as unknown as Parameters<typeof listedBotsFacts>[0],
        false,
        { excludeRemoteHosts: true, isOwnWslHost }
      )
      expect(facts.pairedServerAskBotIds).toEqual(['bot-a'])
      expect(facts.waits['bot-a']).toHaveLength(1)
      expect(facts.waits['bot-a']?.[0]?.label).toBe('Local wait')
    } finally {
      db.close()
    }
  })

  it('delivers first stateless own-WSL notification in FIFO order and filters client events', async () => {
    const { runtime } = makeStoreRuntime()
    const policy: DeviceAccessPolicy = { excludeRemoteHosts: true }
    let resolveOwnWsl!: (owns: boolean) => void
    const ownWslPromise = new Promise<boolean>((resolve) => {
      resolveOwnWsl = resolve
    })
    const notifAdapter = await createDeviceRpcStreamEmitAdapter(
      runtime,
      'notifications.subscribe',
      policy,
      {
        listOwnWslEnvironmentIds: async () => [],
        isOwnWslHost: (envId) =>
          envId === 'wsl-stateless' ? ownWslPromise : Promise.resolve(false)
      }
    )
    expect(notifAdapter).not.toBeNull()
    const delivered: unknown[] = []
    const emitNotif = notifAdapter!.wrapEmit((chunk) => delivered.push(chunk))
    emitNotif({ type: 'ready', subscriptionId: 'sub-1' })
    emitNotif({
      type: 'notification',
      notificationId: 'n-wsl-1',
      executionHost: 'runtime:wsl-stateless'
    })
    emitNotif({
      type: 'notification',
      notificationId: 'n-remote',
      executionHost: 'runtime:remote-mac'
    })
    emitNotif({
      type: 'notification',
      notificationId: 'n-ssh',
      workspaceExecutionHostId: 'ssh:box-1'
    })
    emitNotif({
      type: 'notification',
      notificationId: 'n-local-2',
      workspaceExecutionHostId: 'local'
    })
    emitNotif({ type: 'end' })

    resolveOwnWsl(true)
    await vi.waitFor(() => expect(delivered.at(-1)).toEqual({ type: 'end' }))

    expect(
      delivered.map(
        (e) =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
          (e as { notificationId?: string; type: string }).notificationId ??
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
          (e as { type: string }).type
      )
    ).toEqual(['ready', 'n-wsl-1', 'n-local-2', 'end'])

    const clientAdapter = await createDeviceRpcStreamEmitAdapter(
      runtime,
      'runtime.clientEvents.subscribe',
      policy,
      {
        listOwnWslEnvironmentIds: async () => ['wsl-own'],
        isOwnWslHost: async (id) => id === 'wsl-own'
      }
    )
    const clientEvents: unknown[] = []
    const emitClient = clientAdapter!.wrapEmit((chunk) => clientEvents.push(chunk))
    emitClient({
      type: 'ready',
      subscriptionId: 'c1',
      snapshot: {
        sshStates: [{ targetId: 'box-1', state: { status: 'connected' } }],
        repos: [
          { id: 'repo-1', executionHostId: 'local' },
          { id: 'repo-ssh', executionHostId: 'ssh:box-1' }
        ]
      }
    })
    emitClient({ type: 'sshStateChanged', targetId: 'box-1', state: { status: 'connected' } })
    emitClient({ type: 'relayHostRowsChanged', hostId: 'runtime:remote-mac' })
    emitClient({ type: 'relayHostRowsChanged', hostId: 'runtime:wsl-own' })
    emitClient({ type: 'automationsChanged', selector: { kind: 'ssh', targetId: 'box-1' } })
    emitClient({ type: 'automationsChanged', selector: { kind: 'self' } })
    emitClient({ type: 'worktreesChanged', repoId: 'repo-ssh' })
    emitClient({ type: 'worktreesChanged', repoId: 'repo-1' })
    emitClient({ type: 'end' })
    await vi.waitFor(() => expect(clientEvents.at(-1)).toEqual({ type: 'end' }))

    expect(clientEvents).toEqual([
      {
        type: 'ready',
        subscriptionId: 'c1',
        snapshot: {
          sshStates: [],
          repos: [{ id: 'repo-1', executionHostId: 'local' }]
        }
      },
      { type: 'relayHostRowsChanged', hostId: 'runtime:wsl-own' },
      { type: 'automationsChanged', selector: { kind: 'self' } },
      { type: 'worktreesChanged', repoId: 'repo-1' },
      { type: 'end' }
    ])
  })
})
