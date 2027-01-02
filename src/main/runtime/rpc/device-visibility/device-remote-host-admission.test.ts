import { describe, expect, it, vi } from 'vitest'
import { encodeTerminalStreamJson } from '../../../../shared/terminal/stream/terminal-stream-protocol'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { holdPairedServerAsk } from '../../orchestration/db/federation/paired-server-asks-store'
import {
  relayOrAdmitMobileRequest,
  resolveMobileTrackerRequest
} from '../server/runtime-rpc-mobile-relay-dispatch'
import { installMultiplexSubscribeFrame } from '../methods/terminal/terminal-multiplex-subscribe-frame'
import type { TerminalMultiplexConnection } from '../methods/terminal/terminal-multiplex-connection'
import { TERMINAL_SUBSCRIBE_METHODS } from '../methods/terminal/terminal-subscribe-method'
import { TERMINAL_SEND_METHODS } from '../methods/terminal/terminal-send-method'
import {
  assertDeviceRemoteHostAdmission,
  assertTerminalPtyAllowed,
  assertTerminalTargetAllowed,
  type RemoteHostAdmissionRuntime
} from './device-remote-host-admission'
import { filterDeviceRpcUnaryResult } from './device-rpc-visibility-filter'
import type { DeviceAccessPolicy } from '../../../../shared/remote-runtime/pairing/device-access-policy'

const EXCLUDE_POLICY: DeviceAccessPolicy = { excludeRemoteHosts: true }

function makeAdmissionRuntime(
  overrides?: Partial<RemoteHostAdmissionRuntime>
): RemoteHostAdmissionRuntime {
  const store = {
    getRepos: () => [
      { id: 'repo-local', executionHostId: 'local', connectionId: null },
      { id: 'repo-ssh', executionHostId: 'ssh:box-1', connectionId: 'box-1' }
    ],
    getFolderWorkspaces: () => [
      { id: 'folder-local', executionHostId: 'local' },
      { id: 'folder-ssh', executionHostId: 'ssh:box-1' }
    ],
    getProjectHostSetups: () => [
      { id: 'setup-local', projectId: 'proj-local', hostId: 'local', repoId: 'repo-local' },
      { id: 'setup-ssh', projectId: 'proj-ssh', hostId: 'ssh:box-1', repoId: 'repo-ssh' }
    ],
    getProjects: () => []
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double for admission runtime.
    bots: { list: () => [] } as unknown as RemoteHostAdmissionRuntime['bots'],
    readAgentWorkspaceSet: async () => null,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double for store queries.
    requireStore: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
      store as unknown as ReturnType<NonNullable<RemoteHostAdmissionRuntime['requireStore']>>,
    getTerminalPtyIdForHandle: (handle) => {
      if (handle === 'h-ssh') {
        return 'pty-ssh'
      }
      if (handle === 'h-local') {
        return 'pty-local'
      }
      if (handle === 'h-unknown') {
        return 'pty-unknown'
      }
      return null
    },
    getPtyExecutionHostMetadata: (ptyId) => {
      if (ptyId === 'pty-ssh') {
        return { executionHostId: 'ssh:box-1' }
      }
      if (ptyId === 'pty-local') {
        return { executionHostId: 'local' }
      }
      if (ptyId === 'pty-wsl') {
        return { executionHostId: 'local', hostPlatform: 'linux' }
      }
      return {}
    },
    automationOwnerPrecondition: (id) =>
      id === 'auto-ssh'
        ? { selector: { kind: 'ssh', targetId: 'box-1', targetGeneration: 1 } }
        : { selector: { kind: 'self' } },
    showAutomation: (id) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Automation fields checked by admission.
      (id === 'auto-ssh'
        ? {
            id: 'auto-ssh',
            executionTargetType: 'ssh',
            schedulerOwner: 'ssh_bridge',
            projectId: 'repo-ssh',
            workspaceId: null
          }
        : {
            id: 'auto-local',
            executionTargetType: 'local',
            schedulerOwner: 'local_host_service',
            projectId: 'repo-local',
            workspaceId: null
          }) as unknown as ReturnType<NonNullable<RemoteHostAdmissionRuntime['showAutomation']>>,
    ...overrides
  }
}

describe('device remote-host admission invariants', () => {
  it('blocks remote runtime/ssh executionHost before recipe worktree.rm & paired-desktop routes, allowing own WSL', async () => {
    const replies: { id: string; ok: boolean; error?: { code: string } }[] = []
    const forwarded: string[] = []
    const deps = {
      runtime: {
        getClientDefaultScopeHost: () => 'local' as const,
        ownsRecipeWorkspaceRemoval: () => true
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
      mobileDesktopRelay: {
        localRequestFor: () => null,
        forward: (_target: unknown, envId: string) => {
          forwarded.push(envId)
        }
      } as unknown as Parameters<typeof relayOrAdmitMobileRequest>[0]['mobileDesktopRelay'],
      mobileRelayHostCatalog: null,
      isOwnWslRelayHost: async (id: string) => id === 'wsl-own',
      buildError: (id: string, code: string, message: string) => ({
        id,
        ok: false as const,
        error: { code, message },
        _meta: { runtimeId: 'rt' }
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
    const socket = {
      connectionId: 'conn-1',
      device: { deviceId: 'dev-1', clientId: 'c-1' },
      clientCapabilities: []
    } as unknown as Parameters<typeof relayOrAdmitMobileRequest>[1]['socket']
    const sendBinary = vi.fn()
    const reply = (raw: string) => replies.push(JSON.parse(raw))

    // Remote worktree.rm (recipe check must NOT bypass excludeRemoteHosts)
    const rmRes = await relayOrAdmitMobileRequest(deps, {
      request: {
        id: '1',
        authToken: '',
        method: 'worktree.rm',
        executionHost: 'runtime:remote-mac',
        params: { worktree: 'wt-1' }
      },
      rawMessage: '{}',
      reply,
      sendBinary,
      socket,
      excludeRemoteHosts: true
    })
    expect(rmRes).toBeNull()
    expect(replies.at(-1)?.error?.code).toBe('forbidden')

    // paired-desktop route with excluded remote executionHost
    const pdRes = await relayOrAdmitMobileRequest(deps, {
      request: {
        id: '2',
        authToken: '',
        method: 'settings.get',
        executionHost: 'runtime:remote-mac'
      },
      rawMessage: '{}',
      reply,
      sendBinary,
      socket,
      excludeRemoteHosts: true
    })
    expect(pdRes).toBeNull()
    expect(replies.at(-1)?.error?.code).toBe('forbidden')

    // SSH executionHost
    const sshRes = await relayOrAdmitMobileRequest(deps, {
      request: { id: '3', authToken: '', method: 'worktree.list', executionHost: 'ssh:box-1' },
      rawMessage: '{}',
      reply,
      sendBinary,
      socket,
      excludeRemoteHosts: true
    })
    expect(sshRes).toBeNull()
    expect(replies.at(-1)?.error?.code).toBe('forbidden')

    // Own WSL forwards normally
    const wslRes = await relayOrAdmitMobileRequest(deps, {
      request: {
        id: '4',
        authToken: '',
        method: 'worktree.list',
        executionHost: 'runtime:wsl-own'
      },
      rawMessage: '{}',
      reply,
      sendBinary,
      socket,
      excludeRemoteHosts: true
    })
    expect(wslRes).toBeNull()
    expect(forwarded).toEqual(['wsl-own'])
  })

  it('rejects untagged ssh, managedServer, worktree.rm, session.tabs, terminal handles, empty metadata, automations, and pairedServerAsks', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      holdPairedServerAsk(db, {
        message_id: 'ask-remote',
        server_key: 'sk-remote',
        environment_id: 'remote-mac',
        bot_id: 'bot-a',
        conversation_id: 'c1',
        root_session: '',
        payload: '{}',
        state: 'card'
      })
      holdPairedServerAsk(db, {
        message_id: 'ask-wsl',
        server_key: 'sk-wsl',
        environment_id: 'wsl-own',
        bot_id: 'bot-a',
        conversation_id: 'c2',
        root_session: '',
        payload: '{}',
        state: 'card'
      })

      const runtime = makeAdmissionRuntime({ getExistingOrchestrationDb: () => db })
      const isOwnWsl = async (id: string) => id === 'wsl-own'

      const expectForbidden = async (method: string, params: unknown) => {
        await expect(
          assertDeviceRemoteHostAdmission(runtime, method, params, EXCLUDE_POLICY, isOwnWsl)
        ).rejects.toMatchObject({ code: 'forbidden' })
      }

      await expectForbidden('ssh.getState', { targetId: 'box-1' })
      await expectForbidden('ssh.connect', { targetId: 'box-1' })
      await expectForbidden('managedServer.status', { selector: 'remote-mac' })
      await expectForbidden('managedServer.update', { selector: 'runtime:remote-mac' })
      await expect(
        assertDeviceRemoteHostAdmission(
          runtime,
          'managedServer.status',
          { selector: 'wsl-own' },
          EXCLUDE_POLICY,
          isOwnWsl
        )
      ).resolves.toEqual({ selector: 'wsl-own' })

      await expectForbidden('worktree.rm', { worktree: 'repo-ssh::/srv/app' })
      await expectForbidden('session.tabs.subscribe', { worktree: 'repo-ssh::/srv/app' })

      // Terminal handle resolution & fail-closed on `{}` metadata
      await expectForbidden('terminal.read', { terminal: 'h-ssh' })
      await expectForbidden('terminal.read', { terminal: 'h-unknown' })
      await expect(
        assertDeviceRemoteHostAdmission(
          runtime,
          'terminal.read',
          { terminal: 'h-local' },
          EXCLUDE_POLICY,
          isOwnWsl
        )
      ).resolves.toEqual({ terminal: 'h-local' })

      // automation.create nested SSH destination and runContext
      await expectForbidden('automation.create', {
        name: 'SSH job',
        destination: { selector: { kind: 'ssh', targetId: 'box-1', targetGeneration: 1 } }
      })
      await expectForbidden('automation.create', {
        name: 'Remote job',
        runContext: {
          hostId: 'ssh:box-1',
          repoId: 'repo-ssh',
          projectHostSetupId: 'setup-ssh',
          path: '/srv'
        }
      })

      // automation.update changing ONLY name on an SSH automation (no destination / expectedOwner)
      await expectForbidden('automation.update', {
        id: 'auto-ssh',
        updates: { name: 'Renamed SSH job' }
      })
      // automation.update pointing local automation's updates.runContext or updates.repo to SSH
      await expectForbidden('automation.update', {
        id: 'auto-local',
        updates: {
          runContext: {
            hostId: 'ssh:box-1',
            repoId: 'repo-local',
            projectHostSetupId: 'setup-local',
            path: '/x'
          }
        }
      })
      await expectForbidden('automation.update', {
        id: 'auto-local',
        updates: { repo: 'repo-ssh' }
      })
      await expect(
        assertDeviceRemoteHostAdmission(
          runtime,
          'automation.update',
          { id: 'auto-local', updates: { name: 'Renamed local job' } },
          EXCLUDE_POLICY,
          isOwnWsl
        )
      ).resolves.toEqual({ id: 'auto-local', updates: { name: 'Renamed local job' } })

      // pairedServerAsks.decide blocks non-own-WSL and allows own WSL
      await expectForbidden('pairedServerAsks.decide', {
        messageId: 'ask-remote',
        decision: 'allow'
      })
      await expect(
        assertDeviceRemoteHostAdmission(
          runtime,
          'pairedServerAsks.decide',
          { messageId: 'ask-wsl', decision: 'allow' },
          EXCLUDE_POLICY,
          isOwnWsl
        )
      ).resolves.toEqual({ messageId: 'ask-wsl', decision: 'allow' })
    } finally {
      db.close()
    }
  })

  it('re-verifies delayed waitForLeafPtyId bind in terminal.subscribe and wakeSleptAgentHandle in terminal.send', async () => {
    const runtime = makeAdmissionRuntime()
    const isOwnWsl = async () => false

    // Initially unbound handle passes pre-dispatch for terminal.subscribe / terminal.send...
    await expect(
      assertDeviceRemoteHostAdmission(
        runtime,
        'terminal.subscribe',
        { terminal: 'h-delayed' },
        EXCLUDE_POLICY,
        isOwnWsl
      )
    ).resolves.toEqual({ terminal: 'h-delayed' })

    // ...then waitForLeafPtyId binds it to an SSH PTY and terminal.subscribe MUST throw forbidden!
    const subscribeMethod = TERMINAL_SUBSCRIBE_METHODS[0]!
    const subscribeRuntime = {
      ...runtime,
      parts: {
        records: {
          resolveLeafForHandle: () => null,
          paneWaits: { waitForPtyId: async () => 'pty-ssh' }
        },
        screens: {
          rendererTerminalSerializer: { requestTabMount: () => false }
        },
        events: {
          subscriptions: {
            register: () => {},
            registerOwned: () => ({ releaseIfCurrent: () => {} }),
            unregister: () => {}
          }
        },
        exits: { onPtyExit: () => () => {} }
      }
    }
    const emit = vi.fn()
    await expect(
      subscribeMethod.handler(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
        { terminal: 'h-delayed', client: { id: 'c1', type: 'desktop' } } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
        {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
          runtime: subscribeRuntime as never,
          connectionId: 'conn-1',
          requestId: 'req-1',
          devicePolicy: {
            policy: EXCLUDE_POLICY,
            assertTerminalTargetAllowed: (handle: string, ptyId: string | null) =>
              assertTerminalTargetAllowed(runtime, handle, isOwnWsl, { resolvedPtyId: ptyId })
          }
        } as never,
        emit
      )
    ).rejects.toMatchObject({ code: 'forbidden' })

    // Same for terminal.send: handle wakes into an SSH PTY and MUST throw forbidden before writing!
    const sendMethod = TERMINAL_SEND_METHODS[0]!
    const sendTerminalSpy = vi.fn()
    const sendRuntime = {
      ...runtime,
      parts: {
        resume: { wakeSleptAgentHandle: async () => {} },
        records: { resolveLiveLeafForHandle: () => ({ ptyId: 'pty-ssh' }) },
        views: { getDriver: () => null },
        input: { sendTerminal: sendTerminalSpy }
      }
    }
    await expect(
      sendMethod.handler(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
        { terminal: 'h-slept', text: 'ls', enter: true } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
        {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
          runtime: sendRuntime as never,
          devicePolicy: {
            policy: EXCLUDE_POLICY,
            assertTerminalTargetAllowed: (handle: string, ptyId: string | null) =>
              assertTerminalTargetAllowed(runtime, handle, isOwnWsl, { resolvedPtyId: ptyId })
          }
        } as never
      )
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(sendTerminalSpy).not.toHaveBeenCalled()
  })

  it('rejects SSH PTYs per-frame in terminal.multiplex while allowing local and WSL PTYs', async () => {
    const runtime = makeAdmissionRuntime()
    const streamErrors: { streamId: number; message: string }[] = []
    const emitted: unknown[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
    const state = {
      runtime: {
        ...runtime,
        parts: {
          records: {
            resolveLiveLeafForHandle: (handle: string) => ({
              ptyId: handle === 'h-ssh' ? 'pty-ssh' : 'pty-wsl'
            })
          },
          launches: {
            getPtyExecutionHostMetadata: (ptyId: string) =>
              ptyId === 'pty-ssh'
                ? { executionHostId: 'ssh:box-1', incarnationId: 'inc-1' }
                : { executionHostId: 'local', hostPlatform: 'linux', incarnationId: 'inc-2' }
          }
        }
      },
      pairedDeviceId: 'dev-1',
      closed: false,
      streams: new Map(),
      pendingPtyWaitControllers: new Map(),
      assertTerminalPtyAllowed: (ptyId: string) => assertTerminalPtyAllowed(runtime, ptyId),
      sendStreamError: (streamId: number, message: string) =>
        streamErrors.push({ streamId, message }),
      emit: (chunk: unknown) => emitted.push(chunk),
      detachStream: vi.fn(),
      cancelPendingPtyWaits: vi.fn(),
      registerBinaryStreamHandler: vi.fn(() => () => {})
    } as unknown as TerminalMultiplexConnection

    installMultiplexSubscribeFrame(state)
    await state.handleSubscribeFrame(encodeTerminalStreamJson({ streamId: 7, terminal: 'h-ssh' }))
    expect(streamErrors).toEqual([{ streamId: 7, message: 'forbidden' }])
    expect(emitted).toContainEqual({ type: 'end', streamId: 7 })

    // Local / WSL PTY passes assertTerminalPtyAllowed
    await expect(assertTerminalPtyAllowed(runtime, 'pty-wsl')).resolves.toBeUndefined()
  })

  it('projects excluded trackerAccountHost to null and rejects both untagged and explicit local account setup', async () => {
    const runtime = makeAdmissionRuntime()
    const isOwnWsl = async () => false

    for (const method of ['settings.get', 'settings.update'] as const) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
      const projected = (await filterDeviceRpcUnaryResult(
        runtime,
        method,
        { settings: { trackerAccountHost: 'runtime:remote-mac', hostSettingOverrides: {} } },
        EXCLUDE_POLICY,
        undefined,
        { isOwnWslHost: isOwnWsl }
      )) as { settings: { trackerAccountHost: unknown } }
      expect(projected.settings.trackerAccountHost).toBeNull()
      expect(Object.hasOwn(projected.settings, 'trackerAccountHost')).toBe(true)
    }

    const replies: { error?: { code: string } }[] = []
    const deps = {
      runtime: {
        getClientDefaultScopeHost: () => 'runtime:remote-mac' as const,
        ownsRecipeWorkspaceRemoval: () => false
      },
      mobileRelayHostCatalog: null,
      isOwnWslRelayHost: isOwnWsl,
      buildError: (id: string, code: string, message: string) => ({
        id,
        ok: false as const,
        error: { code, message },
        _meta: { runtimeId: 'rt' }
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
    const socket = { connectionId: 'c1' } as never
    for (const method of ['jira.connect', 'linear.connect', 'linear.selectWorkspace'] as const) {
      // Path 1: untagged request
      const untagged = await resolveMobileTrackerRequest(deps, {
        request: { id: `${method}-untagged`, authToken: '', method },
        authenticatedSocket: socket,
        parentDeviceId: undefined,
        excludeRemoteHosts: true,
        reply: (raw) => replies.push(JSON.parse(raw))
      })
      expect(untagged).toBeNull()
      expect(replies.at(-1)?.error?.code).toBe('forbidden')

      // Path 2: explicit executionHost: 'local'
      const explicitLocal = await resolveMobileTrackerRequest(deps, {
        request: { id: `${method}-local`, authToken: '', method, executionHost: 'local' },
        authenticatedSocket: socket,
        parentDeviceId: undefined,
        excludeRemoteHosts: true,
        reply: (raw) => replies.push(JSON.parse(raw))
      })
      expect(explicitLocal).toBeNull()
      expect(replies.at(-1)?.error?.code).toBe('forbidden')
    }
  })

  it('rejects prefixed id:/path:/name: selectors and ambiguous same-ID cross-host targets before side effects', async () => {
    const store = {
      getRepos: () => [
        {
          id: 'repo-local',
          path: '/Users/me/local-app',
          displayName: 'Local App',
          executionHostId: 'local',
          connectionId: null
        },
        {
          id: 'repo-ssh',
          path: '/srv/app',
          displayName: 'Prod App',
          executionHostId: 'ssh:box-1',
          connectionId: 'box-1'
        },
        {
          id: 'repo-shared',
          path: '/Users/me/shared',
          displayName: 'Shared Local',
          executionHostId: 'local',
          connectionId: null
        },
        {
          id: 'repo-shared',
          path: '/srv/shared',
          displayName: 'Shared Prod',
          executionHostId: 'ssh:box-1',
          connectionId: 'box-1'
        }
      ],
      getFolderWorkspaces: () => [
        {
          id: 'folder-ssh',
          name: 'Remote Folder',
          folderPath: '/srv/folder',
          executionHostId: 'ssh:box-1',
          connectionId: 'box-1'
        }
      ],
      getProjectGroups: () => [],
      getProjectHostSetups: () => [],
      getProjects: () => [],
      getAllWorktreeMeta: () => ({
        'repo-ssh::/srv/app': {
          displayName: 'Prod Worktree',
          hostId: 'ssh:box-1',
          linkedIssue: 42
        },
        'repo-local::/Users/me/local-app': {
          displayName: 'Local Worktree',
          hostId: 'local'
        }
      })
    }
    const runtime = makeAdmissionRuntime({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RuntimeStore test double.
      requireStore: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
        store as unknown as ReturnType<NonNullable<RemoteHostAdmissionRuntime['requireStore']>>
    })

    // Mobile prefixed worktree selectors on worktree.rm and session.tabs.subscribe
    await expect(
      assertDeviceRemoteHostAdmission(
        runtime,
        'worktree.rm',
        { worktree: 'id:repo-ssh::/srv/app' },
        EXCLUDE_POLICY
      )
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      assertDeviceRemoteHostAdmission(
        runtime,
        'session.tabs.subscribe',
        { worktree: 'id:repo-ssh::/srv/app' },
        EXCLUDE_POLICY
      )
    ).rejects.toMatchObject({ code: 'forbidden' })

    // Prefixed repo/workspace selectors on automation.create and automation.update
    await expect(
      assertDeviceRemoteHostAdmission(
        runtime,
        'automation.create',
        { repo: 'id:repo-ssh', name: 'Remote job' },
        EXCLUDE_POLICY
      )
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      assertDeviceRemoteHostAdmission(
        runtime,
        'automation.update',
        { id: 'auto-local', updates: { repo: 'id:repo-ssh' } },
        EXCLUDE_POLICY
      )
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      assertDeviceRemoteHostAdmission(
        runtime,
        'automation.update',
        { id: 'auto-local', updates: { workspace: 'id:repo-ssh::/srv/app' } },
        EXCLUDE_POLICY
      )
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      assertDeviceRemoteHostAdmission(
        runtime,
        'automation.update',
        { id: 'auto-local', updates: { workspace: 'path:/srv/app' } },
        EXCLUDE_POLICY
      )
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      assertDeviceRemoteHostAdmission(
        runtime,
        'automation.update',
        { id: 'auto-local', updates: { workspace: 'name:Prod Worktree' } },
        EXCLUDE_POLICY
      )
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      assertDeviceRemoteHostAdmission(
        runtime,
        'automation.create',
        { repo: 'name:Prod App' },
        EXCLUDE_POLICY
      )
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      assertDeviceRemoteHostAdmission(
        runtime,
        'session.tabs.subscribe',
        { workspace: 'id:folder:folder-ssh' },
        EXCLUDE_POLICY
      )
    ).rejects.toMatchObject({ code: 'forbidden' })

    // Ambiguous same-ID cross-host repo without hostId fails closed; explicit local host succeeds
    await expect(
      assertDeviceRemoteHostAdmission(
        runtime,
        'automation.create',
        { repo: 'id:repo-shared' },
        EXCLUDE_POLICY
      )
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      assertDeviceRemoteHostAdmission(
        runtime,
        'automation.create',
        { repo: 'id:repo-shared', repoHostId: 'local' },
        EXCLUDE_POLICY
      )
    ).resolves.toEqual({ repo: 'id:repo-shared', repoHostId: 'local', approvedHostId: 'local' })
    await expect(
      assertDeviceRemoteHostAdmission(
        runtime,
        'worktree.rm',
        { worktree: 'id:repo-local::/Users/me/local-app' },
        EXCLUDE_POLICY
      )
    ).resolves.toEqual({
      worktree: 'id:repo-local::/Users/me/local-app',
      hostId: 'local',
      approvedHostId: 'local'
    })
  })

  it('rejects branch:release and bare release via authoritative worktrees even when sidebar cache is null, unready, or stale', async () => {
    const store = {
      getRepos: () => [
        {
          id: 'repo-local',
          path: '/Users/me/local-app',
          displayName: 'Local App',
          executionHostId: 'local',
          connectionId: null
        },
        {
          id: 'repo-ssh',
          path: '/srv/app',
          displayName: 'Prod App',
          executionHostId: 'ssh:box-1',
          connectionId: 'box-1'
        }
      ],
      getFolderWorkspaces: () => [],
      getProjectGroups: () => [],
      getProjectHostSetups: () => [],
      getProjects: () => [],
      getAllWorktreeMeta: () => ({})
    }
    const authoritativeWorktrees = [
      {
        id: 'repo-ssh::/srv/app',
        repoId: 'repo-ssh',
        path: '/srv/app',
        branch: 'refs/heads/release',
        displayName: 'release',
        linkedIssue: null,
        hostId: 'ssh:box-1' as const
      },
      {
        id: 'repo-local::/Users/me/local-app',
        repoId: 'repo-local',
        path: '/Users/me/local-app',
        branch: 'refs/heads/local-only',
        displayName: 'local-only',
        linkedIssue: null,
        hostId: 'local' as const
      }
    ]
    const makeScopedRuntime = (
      workspaceRows: RemoteHostAdmissionRuntime['workspaceRows'],
      listResolvedWorktreesForAdmission?: RemoteHostAdmissionRuntime['listResolvedWorktreesForAdmission']
    ) =>
      makeAdmissionRuntime({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RuntimeStore test double.
        requireStore: () =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
          store as unknown as ReturnType<NonNullable<RemoteHostAdmissionRuntime['requireStore']>>,
        workspaceRows,
        listResolvedWorktreesForAdmission
      })

    // 1. Sidebar cache disabled (null), 2. unready (returns null), 3. stale (missing SSH worktree)
    const variants: RemoteHostAdmissionRuntime[] = [
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
      makeScopedRuntime(null, async () => authoritativeWorktrees as never),
      makeScopedRuntime(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
        { resolvedWorktrees: () => null } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
        async () => authoritativeWorktrees as never
      ),
      makeScopedRuntime(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
        { resolvedWorktrees: () => [authoritativeWorktrees[1]] } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
        async () => authoritativeWorktrees as never
      )
    ]

    for (const rt of variants) {
      for (const selector of ['branch:release', 'release'] as const) {
        await expect(
          assertDeviceRemoteHostAdmission(rt, 'worktree.rm', { worktree: selector }, EXCLUDE_POLICY)
        ).rejects.toMatchObject({ code: 'forbidden' })
        await expect(
          assertDeviceRemoteHostAdmission(
            rt,
            'session.tabs.subscribe',
            { worktree: selector },
            EXCLUDE_POLICY
          )
        ).rejects.toMatchObject({ code: 'forbidden' })
        await expect(
          assertDeviceRemoteHostAdmission(
            rt,
            'automation.update',
            { id: 'auto-local', updates: { workspace: selector } },
            EXCLUDE_POLICY
          )
        ).rejects.toMatchObject({ code: 'forbidden' })
      }
      // Authoritative local-only branch still succeeds and pins exact id: selector + approvedHostId
      await expect(
        assertDeviceRemoteHostAdmission(
          rt,
          'session.tabs.subscribe',
          { worktree: 'branch:local-only' },
          EXCLUDE_POLICY
        )
      ).resolves.toEqual({
        worktree: 'id:repo-local::/Users/me/local-app',
        approvedHostId: 'local'
      })
    }

    // 4. Authoritative worktree listing unavailable/throws -> fail-closed for non-local selectors
    const unavailableRt = makeScopedRuntime(null, async () => {
      throw new Error('scan_unavailable')
    })
    await expect(
      assertDeviceRemoteHostAdmission(
        unavailableRt,
        'worktree.rm',
        { worktree: 'branch:release' },
        EXCLUDE_POLICY
      )
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      assertDeviceRemoteHostAdmission(
        unavailableRt,
        'worktree.rm',
        { worktree: 'release' },
        EXCLUDE_POLICY
      )
    ).rejects.toMatchObject({ code: 'forbidden' })
  })
})
