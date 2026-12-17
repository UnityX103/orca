import { describe, expect, it } from 'vitest'
import type { DeviceAccessPolicy } from '../../../../shared/remote-runtime/pairing/device-access-policy'
import { repoIconId } from '../../sidebar-inputs/repo-icons/repo-icon-data-urls'
import type { RemoteHostAdmissionRuntime } from './device-remote-host-admission'
import { filterDeviceRpcUnaryResult } from './device-rpc-visibility-filter'

const EXCLUDE_ONLY: DeviceAccessPolicy = { excludeRemoteHosts: true }

function makePolicyRuntime(
  overrides?: Partial<RemoteHostAdmissionRuntime>
): RemoteHostAdmissionRuntime {
  const localIcon = {
    type: 'image' as const,
    source: 'github' as const,
    src: 'https://a.test/local.png'
  }
  const sshIcon = {
    type: 'image' as const,
    source: 'github' as const,
    src: 'https://a.test/ssh.png'
  }
  const store = {
    getRepos: () => [
      {
        id: 'repo-shared',
        path: '/Users/me/shared',
        displayName: 'Shared',
        executionHostId: 'local',
        connectionId: null,
        repoIcon: localIcon
      },
      {
        id: 'repo-shared',
        path: '/srv/shared',
        displayName: 'Shared',
        executionHostId: 'ssh:prod',
        connectionId: 'prod',
        repoIcon: sshIcon
      },
      {
        id: 'repo-ssh-only',
        path: '/srv/only',
        displayName: 'SSH Only',
        executionHostId: 'ssh:prod',
        connectionId: 'prod',
        repoIcon: sshIcon
      }
    ],
    getFolderWorkspaces: () => [],
    getProjectGroups: () => [],
    getProjectHostSetups: () => [],
    getProjects: () => [],
    getAllWorktreeMeta: () => ({})
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
    bots: { list: () => [] } as unknown as RemoteHostAdmissionRuntime['bots'],
    readAgentWorkspaceSet: async () => null,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RuntimeStore test double.
    requireStore: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
      store as unknown as ReturnType<NonNullable<RemoteHostAdmissionRuntime['requireStore']>>,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
    repoIconDataUrls: {
      idsByRepo: () => ({
        'local|repo-shared': repoIconId(localIcon)!,
        'ssh:prod|repo-shared': repoIconId(sshIcon)!,
        'ssh:prod|repo-ssh-only': repoIconId(sshIcon)!
      })
    } as unknown as RemoteHostAdmissionRuntime['repoIconDataUrls'],
    ...overrides
  }
}

describe('device remote-host unary policy regressions', () => {
  it('trims automation items and waits and blocks historical SSH runs in list and single-run replies', async () => {
    const runtime = makePolicyRuntime({
      showAutomation: (id) =>
        id === 'auto-local'
          ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
            ({
              id: 'auto-local',
              executionTargetType: 'local',
              runContext: { hostId: 'local' }
            } as never)
          : // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
            ({
              id: 'auto-ssh',
              executionTargetType: 'ssh',
              runContext: { hostId: 'ssh:prod' }
            } as never)
    })

    const listed = await filterDeviceRpcUnaryResult(
      runtime,
      'automation.list',
      {
        automations: [
          { id: 'auto-local', executionTargetType: 'local' },
          { id: 'auto-ssh', executionTargetType: 'ssh' }
        ],
        items: [
          { automationId: 'auto-local', selector: { kind: 'self' }, usageSummary: null },
          {
            automationId: 'auto-ssh',
            selector: { kind: 'ssh', targetId: 'prod', targetGeneration: 1 },
            usageSummary: null
          }
        ],
        firedWaits: ['auto-local', 'auto-ssh'],
        waits: [{ automationId: 'auto-local' }, { automationId: 'auto-ssh' }]
      },
      EXCLUDE_ONLY
    )
    expect(listed).toEqual({
      automations: [{ id: 'auto-local', executionTargetType: 'local' }],
      items: [{ automationId: 'auto-local', selector: { kind: 'self' }, usageSummary: null }],
      firedWaits: ['auto-local'],
      waits: [{ automationId: 'auto-local' }]
    })

    // Historical SSH run belonging to a now-local automation must be filtered from list runs
    const runsList = await filterDeviceRpcUnaryResult(
      runtime,
      'automation.runs',
      {
        runs: [
          { id: 'run-local', automationId: 'auto-local', runContext: { hostId: 'local' } },
          { id: 'run-hist-ssh', automationId: 'auto-local', runContext: { hostId: 'ssh:prod' } }
        ]
      },
      EXCLUDE_ONLY
    )
    expect(runsList).toEqual({
      runs: [{ id: 'run-local', automationId: 'auto-local', runContext: { hostId: 'local' } }]
    })

    // Single-run reply with historical SSH runContext must be rejected
    await expect(
      filterDeviceRpcUnaryResult(
        runtime,
        'automation.runs',
        {
          run: {
            id: 'run-hist-ssh',
            automationId: 'auto-local',
            runContext: { hostId: 'ssh:prod' }
          }
        },
        EXCLUDE_ONLY
      )
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('strips remote computer members from bot groups under excludeRemoteHosts-only while keeping own-WSL', async () => {
    const runtime = makePolicyRuntime()
    const isOwnWslHost = async (envId: string) => envId === 'wsl-own'

    const res = await filterDeviceRpcUnaryResult(
      runtime,
      'bots.groups.list',
      {
        groups: [
          {
            id: 'g1',
            name: 'Room',
            members: [{ botId: 'bot-a', sessionId: 's1' }],
            remoteMembers: [
              { environmentId: 'wsl-own', botId: 'bot-wsl', computer: 'WSL' },
              { environmentId: 'remote-mac', botId: 'bot-mac', computer: 'Mac Studio' }
            ]
          }
        ]
      },
      EXCLUDE_ONLY,
      undefined,
      { isOwnWslHost }
    )
    expect(res).toEqual({
      groups: [
        {
          id: 'g1',
          name: 'Room',
          members: [{ botId: 'bot-a', sessionId: 's1' }],
          remoteMembers: [{ environmentId: 'wsl-own', botId: 'bot-wsl', computer: 'WSL' }]
        }
      ]
    })
  })

  it('preserves local copies of same-ID cross-host repos, filters merged project catalogs, ordered icon arrays, and creations map', async () => {
    const runtime = makePolicyRuntime()
    const localHash = repoIconId({
      type: 'image',
      source: 'github',
      src: 'https://a.test/local.png'
    })!
    const sshHash = repoIconId({
      type: 'image',
      source: 'github',
      src: 'https://a.test/ssh.png'
    })!

    // Same-ID cross-host repo keeps local row and local host|repo icon key, drops ssh:prod copies
    const repoList = await filterDeviceRpcUnaryResult(
      runtime,
      'repo.list',
      {
        repos: [
          { id: 'repo-shared', path: '/Users/me/shared', executionHostId: 'local' },
          {
            id: 'repo-shared',
            path: '/srv/shared',
            executionHostId: 'ssh:prod',
            connectionId: 'prod'
          }
        ],
        repoIconIds: {
          'local|repo-shared': localHash,
          'ssh:prod|repo-shared': sshHash
        }
      },
      EXCLUDE_ONLY
    )
    expect(repoList).toEqual({
      repos: [{ id: 'repo-shared', path: '/Users/me/shared', executionHostId: 'local' }],
      repoIconIds: { 'local|repo-shared': localHash }
    })

    // Merged projectSections catalog keeps mixed project and removes remote-only project
    const sections = await filterDeviceRpcUnaryResult(
      runtime,
      'mobileRelay.projectSections',
      {
        catalog: {
          repos: [
            { id: 'repo-shared', executionHostId: 'local' },
            { id: 'repo-shared', executionHostId: 'ssh:prod', connectionId: 'prod' },
            { id: 'repo-remote', executionHostId: 'runtime:other-mac' }
          ],
          projects: [
            { id: 'proj-mixed', displayName: 'Mixed Project' },
            { id: 'proj-remote-only', displayName: 'Remote Only Secret' }
          ],
          setups: [
            { id: 's-local', projectId: 'proj-mixed', hostId: 'local', repoId: 'repo-shared' },
            {
              id: 's-ssh',
              projectId: 'proj-mixed',
              hostId: 'ssh:prod',
              connectionId: 'prod',
              repoId: 'repo-shared'
            },
            {
              id: 's-remote',
              projectId: 'proj-remote-only',
              hostId: 'runtime:other-mac',
              repoId: 'repo-remote'
            }
          ]
        }
      },
      EXCLUDE_ONLY
    )
    expect(sections).toEqual({
      catalog: {
        repos: [{ id: 'repo-shared', executionHostId: 'local' }],
        projects: [{ id: 'proj-mixed', displayName: 'Mixed Project' }],
        setups: [{ id: 's-local', projectId: 'proj-mixed', hostId: 'local', repoId: 'repo-shared' }]
      }
    })

    // sidebarInputs.repoIcons returns ordered array with null for hidden hashes
    const icons = await filterDeviceRpcUnaryResult(
      runtime,
      'sidebarInputs.repoIcons',
      {
        icons: [
          { id: sshHash, dataUrl: 'data:image/png;base64,SECRET' },
          { id: localHash, dataUrl: 'data:image/png;base64,LOCAL' }
        ]
      },
      EXCLUDE_ONLY
    )
    expect(icons).toEqual({
      icons: [
        { id: sshHash, dataUrl: null },
        { id: localHash, dataUrl: 'data:image/png;base64,LOCAL' }
      ]
    })

    // sidebarInputs.workspaceCreations filters record map entries
    const creations = await filterDeviceRpcUnaryResult(
      runtime,
      'sidebarInputs.workspaceCreations',
      {
        revision: 3,
        creations: {
          cLocal: { repoId: 'repo-shared', worktreeId: 'local|repo-shared::/Users/me/shared/wt-1' },
          cSsh: { repoId: 'repo-ssh-only', worktreeId: 'ssh:prod|repo-ssh-only::/srv/only/wt-1' },
          cSshNoWt: { repoId: 'repo-ssh-only' }
        }
      },
      EXCLUDE_ONLY
    )
    expect(creations).toEqual({
      revision: 3,
      creations: {
        cLocal: { repoId: 'repo-shared', worktreeId: 'local|repo-shared::/Users/me/shared/wt-1' }
      }
    })
  })

  it('recursively prunes terminal.list visualLayouts when same-worktree limit=1 truncates a handle', async () => {
    const runtime = makePolicyRuntime()
    const res = await filterDeviceRpcUnaryResult(
      runtime,
      'terminal.list',
      {
        terminals: [
          {
            handle: 'h-local-1',
            worktreeId: 'local|repo-shared::/Users/me/shared',
            executionHostId: 'local'
          },
          {
            handle: 'h-local-2',
            worktreeId: 'local|repo-shared::/Users/me/shared',
            executionHostId: 'local'
          },
          {
            handle: 'h-ssh',
            worktreeId: 'ssh:prod|repo-ssh-only::/srv/only',
            executionHostId: 'ssh:prod'
          }
        ],
        visualLayouts: [
          {
            worktreeId: 'local|repo-shared::/Users/me/shared',
            worktreePath: '/Users/me/shared',
            root: {
              type: 'group',
              groupId: 'g-1',
              activeTabId: 'tab-2',
              tabs: [
                {
                  tabId: 'tab-1',
                  title: 'Shell',
                  activeLeafId: 'leaf-2',
                  panes: {
                    type: 'pane-split',
                    direction: 'vertical',
                    first: {
                      type: 'terminal',
                      handle: 'h-local-1',
                      tabId: 'tab-1',
                      leafId: 'leaf-1',
                      title: 'One',
                      connected: true,
                      active: false
                    },
                    second: {
                      type: 'terminal',
                      handle: 'h-local-2',
                      tabId: 'tab-1',
                      leafId: 'leaf-2',
                      title: 'Two',
                      connected: true,
                      active: true
                    }
                  }
                },
                {
                  tabId: 'tab-2',
                  title: 'Truncated',
                  activeLeafId: 'leaf-3',
                  panes: {
                    type: 'terminal',
                    handle: 'h-local-2',
                    tabId: 'tab-2',
                    leafId: 'leaf-3',
                    title: 'Two',
                    connected: true,
                    active: true
                  }
                }
              ]
            }
          }
        ],
        topologyRevisions: {
          'local|repo-shared::/Users/me/shared': 5,
          'ssh:prod|repo-ssh-only::/srv/only': 9
        },
        totalCount: 3,
        truncated: false
      },
      EXCLUDE_ONLY,
      { limit: 1 }
    )

    expect(res).toEqual({
      terminals: [
        {
          handle: 'h-local-1',
          worktreeId: 'local|repo-shared::/Users/me/shared',
          executionHostId: 'local'
        }
      ],
      visualLayouts: [
        {
          worktreeId: 'local|repo-shared::/Users/me/shared',
          worktreePath: '/Users/me/shared',
          root: {
            type: 'group',
            groupId: 'g-1',
            activeTabId: 'tab-1',
            tabs: [
              {
                tabId: 'tab-1',
                title: 'Shell',
                activeLeafId: 'leaf-1',
                panes: {
                  type: 'terminal',
                  handle: 'h-local-1',
                  tabId: 'tab-1',
                  leafId: 'leaf-1',
                  title: 'One',
                  connected: true,
                  active: true
                }
              }
            ]
          }
        }
      ],
      topologyRevisions: { 'local|repo-shared::/Users/me/shared': 5 },
      totalCount: 2,
      truncated: true
    })
  })

  it('re-indexes deferredIcons on repo.list/project.list, keeps own-WSL sidebarInputs.repoIcons, and filters roster clients by onClient', async () => {
    const localIcon = {
      type: 'image' as const,
      source: 'github' as const,
      src: 'https://a.test/local.png'
    }
    const wslIcon = {
      type: 'image' as const,
      source: 'github' as const,
      src: 'https://a.test/wsl.png'
    }
    const sshIcon = {
      type: 'image' as const,
      source: 'github' as const,
      src: 'https://a.test/ssh.png'
    }
    const localHash = repoIconId(localIcon)!
    const wslHash = repoIconId(wslIcon)!
    const sshHash = repoIconId(sshIcon)!
    const isOwnWslHost = async (envId: string) => envId === 'wsl-own'

    const store = {
      getRepos: () => [
        {
          id: 'repo-ssh',
          path: '/srv/ssh',
          executionHostId: 'ssh:prod',
          connectionId: 'prod',
          repoIcon: sshIcon
        },
        {
          id: 'repo-local',
          path: '/Users/me/local',
          executionHostId: 'local',
          connectionId: null,
          repoIcon: localIcon
        },
        {
          id: 'repo-wsl',
          path: '/home/u/wsl',
          executionHostId: 'runtime:wsl-own',
          connectionId: null,
          repoIcon: wslIcon
        }
      ],
      getFolderWorkspaces: () => [],
      getProjectGroups: () => [],
      getProjectHostSetups: () => [
        { id: 's-ssh', projectId: 'proj-ssh', hostId: 'ssh:prod', repoId: 'repo-ssh' },
        { id: 's-local', projectId: 'proj-local', hostId: 'local', repoId: 'repo-local' }
      ],
      getProjects: () => [
        { id: 'proj-ssh', sourceRepoIds: ['repo-ssh'] },
        { id: 'proj-local', sourceRepoIds: ['repo-local'] }
      ],
      getAllWorktreeMeta: () => ({})
    }
    const runtime = makePolicyRuntime({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RuntimeStore test double.
      requireStore: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
        store as unknown as ReturnType<NonNullable<RemoteHostAdmissionRuntime['requireStore']>>,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
      repoIconDataUrls: {
        idsByRepo: () => ({
          'ssh:prod|repo-ssh': sshHash,
          'local|repo-local': localHash,
          'runtime:wsl-own|repo-wsl': wslHash
        })
      } as unknown as RemoteHostAdmissionRuntime['repoIconDataUrls']
    })

    // 1. repo.list filters SSH row at index 0 and re-indexes deferredIcons to [0, 1]
    const repoList = await filterDeviceRpcUnaryResult(
      runtime,
      'repo.list',
      {
        repos: [
          { id: 'repo-ssh', executionHostId: 'ssh:prod', connectionId: 'prod' },
          { id: 'repo-local', executionHostId: 'local' },
          { id: 'repo-wsl', executionHostId: 'runtime:wsl-own' }
        ],
        repoIconIds: {
          'ssh:prod|repo-ssh': sshHash,
          'local|repo-local': localHash,
          'runtime:wsl-own|repo-wsl': wslHash
        },
        deferredIcons: [
          { index: 0, id: 'inline-ssh' },
          { index: 1, id: 'inline-local' },
          { index: 2, id: 'inline-wsl' }
        ]
      },
      EXCLUDE_ONLY,
      undefined,
      { isOwnWslHost }
    )
    expect(repoList).toEqual({
      repos: [
        { id: 'repo-local', executionHostId: 'local' },
        { id: 'repo-wsl', executionHostId: 'runtime:wsl-own' }
      ],
      repoIconIds: {
        'local|repo-local': localHash,
        'runtime:wsl-own|repo-wsl': wslHash
      },
      deferredIcons: [
        { index: 0, id: 'inline-local' },
        { index: 1, id: 'inline-wsl' }
      ]
    })

    // 2. project.list also re-indexes deferredIcons after dropping remote-only project
    const projList = await filterDeviceRpcUnaryResult(
      runtime,
      'project.list',
      {
        projects: [
          { id: 'proj-ssh', sourceRepoIds: ['repo-ssh'] },
          { id: 'proj-local', sourceRepoIds: ['repo-local'] }
        ],
        deferredIcons: [
          { index: 0, id: 'proj-inline-ssh' },
          { index: 1, id: 'proj-inline-local' }
        ]
      },
      EXCLUDE_ONLY,
      undefined,
      { isOwnWslHost }
    )
    expect(projList).toEqual({
      projects: [{ id: 'proj-local', sourceRepoIds: ['repo-local'] }],
      deferredIcons: [{ index: 0, id: 'proj-inline-local' }]
    })

    // 3. sidebarInputs.repoIcons preserves own-WSL icon data URL while redacting SSH hash to null
    const iconsReply = await filterDeviceRpcUnaryResult(
      runtime,
      'sidebarInputs.repoIcons',
      {
        icons: [
          { id: sshHash, dataUrl: 'data:image/png;base64,SSH' },
          { id: wslHash, dataUrl: 'data:image/png;base64,WSL' },
          { id: localHash, dataUrl: 'data:image/png;base64,LOCAL' }
        ]
      },
      EXCLUDE_ONLY,
      { ids: [sshHash, wslHash, localHash] },
      { isOwnWslHost }
    )
    expect(iconsReply).toEqual({
      icons: [
        { id: sshHash, dataUrl: null },
        { id: wslHash, dataUrl: 'data:image/png;base64,WSL' },
        { id: localHash, dataUrl: 'data:image/png;base64,LOCAL' }
      ]
    })

    // 4. bots.roster filters remote connected clients identified via onClient or environmentId
    const roster = await filterDeviceRpcUnaryResult(
      runtime,
      'bots.roster',
      {
        bots: [{ id: 'bot-a' }],
        clients: [
          { onClient: 'install_remote', bots: [{ id: 'remote-bot' }] },
          { onClient: 'wsl-own', bots: [{ id: 'wsl-bot' }] },
          { environmentId: 'remote-mac', bots: [{ id: 'mac-bot' }] }
        ]
      },
      EXCLUDE_ONLY,
      undefined,
      { isOwnWslHost }
    )
    expect(roster).toEqual({
      bots: [{ id: 'bot-a' }],
      clients: [{ onClient: 'wsl-own', bots: [{ id: 'wsl-bot' }] }]
    })
  })
})
