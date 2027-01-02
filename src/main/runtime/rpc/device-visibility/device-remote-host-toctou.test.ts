import { describe, expect, it, vi } from 'vitest'
import type { DeviceAccessPolicy } from '../../../../shared/remote-runtime/pairing/device-access-policy'
import { RuntimeAutomationController } from '../../integrations/automations/runtime-automation-controller'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { SESSION_TAB_METHODS } from '../methods/session-tabs/session-tabs'
import { RuntimeResolvedWorktreeCache } from '../../workspaces/catalog/runtime-resolved-worktree-cache'
import { resolveRuntimeWorktreeRemovalTarget } from '../../workspaces/removal/runtime-worktree-removal-target'
import { assertDeviceRemoteHostAdmission } from './device-remote-host-admission'
import {
  createDeviceRpcContextGuards,
  runStreamingWithDevicePolicy,
  runUnaryWithDevicePolicy
} from './device-rpc-dispatch-policy'
import {
  assertWorktreeRemovalTargetAllowed,
  resolveGuardedWorktreeRemovalTarget
} from './device-remote-host-terminal-admission'

const EXCLUDE_POLICY: DeviceAccessPolicy = { excludeRemoteHosts: true }

function makeStore() {
  const repos = [
    {
      id: 'repo-local',
      path: '/Users/me/local-app',
      displayName: 'Local App',
      executionHostId: 'local' as const,
      connectionId: null
    },
    {
      id: 'repo-ssh',
      path: '/srv/tree',
      displayName: 'SSH App',
      executionHostId: 'ssh:box-1' as const,
      connectionId: 'box-1'
    }
  ]
  return {
    getRepos: () => repos,
    getRepo: (id: string) => repos.find((repo) => repo.id === id),
    getRepoForHost: (id: string, hostId: string) =>
      repos.find((repo) => repo.id === id && repo.executionHostId === hostId),
    getRepoRegistrations: (id: string) => repos.filter((repo) => repo.id === id),
    getFolderWorkspaces: () => [],
    getProjectGroups: () => [],
    getProjectHostSetups: () => [],
    getProjects: () => [],
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined,
    getWorktreeMetaForHost: () => undefined
  }
}

describe('device remote-host zero-match fail-closed and cache-invalidation TOCTOU pinning', () => {
  it('fails closed with forbidden when authoritative worktree/repo resolution yields zero matches', async () => {
    const store = makeStore()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
    const runtime = {
      bots: { list: () => [] },
      readAgentWorkspaceSet: async () => null,
      requireStore: () => store,
      listResolvedWorktreesForAdmission: async () => [
        {
          id: 'repo-local::/Users/me/local-app',
          repoId: 'repo-local',
          path: '/Users/me/local-app',
          branch: 'refs/heads/main',
          displayName: 'main',
          linkedIssue: null,
          hostId: 'local' as const
        }
      ]
    } as unknown as OrcaRuntimeService

    for (const [method, params] of [
      ['worktree.rm', { worktree: 'branch:release' }],
      ['worktree.rm', { worktree: 'release' }],
      ['session.tabs.subscribe', { worktree: 'branch:release' }],
      ['session.tabs.subscribe', { worktree: 'release' }],
      ['automation.update', { id: 'auto-local', updates: { workspace: 'branch:release' } }],
      ['automation.create', { repo: 'name:nonexistent' }],
      ['worktree.rm', { worktree: 'id:unknown-repo::/tmp/missing' }],
      ['worktree.rm', { worktree: 'id:repo-local::/invented' }],
      ['session.tabs.subscribe', { worktree: 'id:repo-local::/invented' }],
      [
        'automation.update',
        { id: 'auto-local', updates: { workspace: 'id:repo-local::/invented' } }
      ]
    ] as const) {
      await expect(
        assertDeviceRemoteHostAdmission(runtime, method, params, EXCLUDE_POLICY)
      ).rejects.toMatchObject({ code: 'forbidden' })
    }
  })

  it('pins approved alias to exact id:<worktreeId> and local host so cache invalidation before worktree.rm never drifts to SSH', async () => {
    const store = makeStore()
    const cache = new RuntimeResolvedWorktreeCache()
    const localRow = {
      id: 'repo-local::/Users/me/local-app',
      repoId: 'repo-local',
      path: '/Users/me/local-app',
      branch: 'refs/heads/release',
      displayName: 'release',
      linkedIssue: null,
      hostId: 'local' as const
    }
    const sshRow = {
      id: 'repo-ssh::/srv/tree',
      repoId: 'repo-ssh',
      path: '/srv/tree',
      branch: 'refs/heads/release',
      displayName: 'release',
      linkedIssue: null,
      hostId: 'ssh:box-1' as const
    }
    let currentRows: (typeof localRow | typeof sshRow)[] = [localRow]
    let revision = 1
    const listFromCache = async () =>
      (
        await cache.getSnapshot(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
          async () => ({ worktrees: currentRows as never, platformByRepoId: new Map() }),
          60_000,
          revision
        )
      ).worktrees

    // Phase 1 (admission): cache holds only the local 'release' worktree.
    await listFromCache()

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
    const runtime = {
      bots: { list: () => [] },
      readAgentWorkspaceSet: async () => null,
      requireStore: () => store,
      listRepos: () => store.getRepos(),
      listResolvedWorktreesForAdmission: listFromCache
    } as unknown as OrcaRuntimeService

    const removedTargets: { id: string; hostId?: string }[] = []
    const guards = createDeviceRpcContextGuards(runtime, EXCLUDE_POLICY)

    // Dispatch worktree.rm with alias 'branch:release'. Between admission and handler execution,
    // invalidate & refresh the cache so 'branch:release' now points ONLY to SSH!
    await runUnaryWithDevicePolicy({
      runtime,
      methodName: 'worktree.rm',
      params: { worktree: 'branch:release' },
      policy: EXCLUDE_POLICY,
      invoke: async (effectiveParams) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
        const pinned = effectiveParams as { worktree: string; hostId?: string }
        // Admission MUST have pinned the alias to the exact local worktree ID and local host.
        expect(pinned.worktree).toBe('id:repo-local::/Users/me/local-app')
        expect(pinned.hostId).toBe('local')

        // Simulate RuntimeResolvedWorktreeCache invalidating and refreshing to only the SSH 'release' row!
        currentRows = [sshRow]
        revision += 1
        cache.invalidateResolved()
        await listFromCache()

        // Real downstream removal resolver runs against the refreshed cache with the pinned selector & hostId.
        const target = await resolveRuntimeWorktreeRemovalTarget({
          selector: pinned.worktree,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
          store: store as never,
          skipCheckoutGuard: true,
          rowDeps: () =>
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
            ({
              store,
              scanRepo: async (repo: { id: string }) => ({
                ok: true,
                worktrees:
                  repo.id === 'repo-local'
                    ? [
                        {
                          id: localRow.id,
                          path: localRow.path,
                          branch: localRow.branch,
                          head: 'abc123',
                          isBare: false,
                          isMainWorktree: true
                        }
                      ]
                    : [
                        {
                          id: sshRow.id,
                          path: sshRow.path,
                          branch: sshRow.branch,
                          head: 'def456',
                          isBare: false,
                          isMainWorktree: true
                        }
                      ]
              }),
              listFolderWorkspaces: () => []
            }) as never,
          validateSelector: () => null,
          matchWorktree: (sel, candidates) => {
            const wantId = sel.startsWith('id:') ? sel.slice(3) : sel
            const found = candidates.find((c) => c.id === wantId)
            if (!found) {
              throw new Error('selector_not_found')
            }
            return found
          },
          resolveWorktree: async () => {
            throw new Error('must not fall back to alias scan after exact id pinning')
          },
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
          requiredHostId: pinned.hostId as 'local'
        })
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
        await assertWorktreeRemovalTargetAllowed(guards, target, pinned.hostId as 'local')
        removedTargets.push({ id: target.id, hostId: target.registered?.hostId })
        return { removed: true }
      }
    })

    expect(removedTargets).toEqual([{ id: 'repo-local::/Users/me/local-app', hostId: 'local' }])

    // Also verify streaming (session.tabs.subscribe) and automation.update receive pinned selectors.
    currentRows = [localRow]
    revision += 1
    cache.invalidateResolved()
    await listFromCache()
    const seenStreamParams = vi.fn()
    await runStreamingWithDevicePolicy({
      runtime,
      methodName: 'session.tabs.subscribe',
      params: { worktree: 'release' },
      policy: EXCLUDE_POLICY,
      emit: () => {},
      invoke: async (_emit, effectiveParams) => {
        seenStreamParams(effectiveParams)
        return { ok: true }
      }
    })
    expect(seenStreamParams).toHaveBeenCalledWith({
      worktree: 'id:repo-local::/Users/me/local-app',
      approvedHostId: 'local'
    })

    const admittedUpdate = await assertDeviceRemoteHostAdmission(
      runtime,
      'automation.update',
      { id: 'auto-local', updates: { workspace: 'branch:release' } },
      EXCLUDE_POLICY
    )
    expect(admittedUpdate).toEqual({
      id: 'auto-local',
      updates: {
        workspace: 'id:repo-local::/Users/me/local-app',
        approvedHostId: 'local'
      }
    })
  })

  it('propagates approvedHostId to automation.update and session.tabs.subscribe and rejects same-ID cache drift to SSH', async () => {
    const localRepo = {
      id: 'repo-shared',
      path: '/shared/tree',
      displayName: 'Shared Local',
      executionHostId: 'local' as const,
      connectionId: null
    }
    const sshRepo = {
      id: 'repo-shared',
      path: '/shared/tree',
      displayName: 'Shared SSH',
      executionHostId: 'ssh:box-1' as const,
      connectionId: 'box-1'
    }
    const localRow = {
      id: 'repo-shared::/shared/tree',
      repoId: 'repo-shared',
      path: '/shared/tree',
      branch: 'refs/heads/release',
      displayName: 'release',
      linkedIssue: null,
      hostId: 'local' as const
    }
    const sshRow = {
      id: 'repo-shared::/shared/tree',
      repoId: 'repo-shared',
      path: '/shared/tree',
      branch: 'refs/heads/release',
      displayName: 'release',
      linkedIssue: null,
      hostId: 'ssh:box-1' as const
    }
    let currentRows: (typeof localRow | typeof sshRow)[] = [localRow]
    const updateAutomationSpy = vi.fn()
    const existingAuto = {
      id: 'auto-local',
      name: 'Local Job',
      projectId: 'repo-shared',
      workspaceMode: 'existing' as const,
      workspaceId: localRow.id
    }
    const store = {
      getRepos: () => [localRepo, sshRepo],
      getFolderWorkspaces: () => [],
      getProjectGroups: () => [],
      getProjectHostSetups: () => [],
      getProjects: () => [],
      getAllWorktreeMeta: () => ({}),
      listAutomations: () => [existingAuto],
      updateAutomation: updateAutomationSpy
    }
    const registerCleanupSpy = vi.fn()
    const listMobileSessionTabsSpy = vi.fn(async () => ({
      worktree: localRow.id,
      tabs: []
    }))
    const onChangedSpy = vi.fn(() => () => {})
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
    const runtime = {
      bots: { list: () => [] },
      readAgentWorkspaceSet: async () => null,
      requireStore: () => store,
      listResolvedWorktreesForAdmission: async () => currentRows,
      registerSubscriptionCleanup: registerCleanupSpy,
      cleanupSubscription: vi.fn(),
      listMobileSessionTabs: listMobileSessionTabsSpy,
      onMobileSessionTabsChanged: onChangedSpy,
      onAgentListChanged: () => () => {}
    } as unknown as OrcaRuntimeService
    const guards = createDeviceRpcContextGuards(runtime, EXCLUDE_POLICY)

    // 1. automation.update: admission pins workspace + approvedHostId='local'; before controller runs,
    // cache switches to SSH so downstream resolution would see ssh:box-1 -> must reject forbidden before store write!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
    const controller = new RuntimeAutomationController(store as never, {
      showManagedWorktree: async (_sel, _hostId) => ({
        id: sshRow.id,
        repoId: sshRow.repoId,
        path: sshRow.path,
        hostId: 'ssh:box-1'
      }),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
      showRepo: async () => sshRepo as never
    })
    await expect(
      runUnaryWithDevicePolicy({
        runtime,
        methodName: 'automation.update',
        params: { id: 'auto-local', updates: { workspace: 'branch:release' } },
        policy: EXCLUDE_POLICY,
        invoke: async (effectiveParams) => {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
          const p = effectiveParams as {
            id: string
            updates: { workspace: string; approvedHostId?: 'local' }
          }
          expect(p.updates.workspace).toBe('id:repo-shared::/shared/tree')
          expect(p.updates.approvedHostId).toBe('local')
          currentRows = [sshRow]
          return await controller.update(p.id, p.updates)
        }
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(updateAutomationSpy).not.toHaveBeenCalled()

    // 2. session.tabs.subscribe: reset cache to local for admission, switch to SSH before handler runs ->
    // real session.tabs.subscribe handler must reject forbidden before registering, reading tabs, or emitting!
    currentRows = [localRow]
    const subscribeMethod = SESSION_TAB_METHODS.find((m) => m.name === 'session.tabs.subscribe')!
    const emitted: unknown[] = []
    await expect(
      runStreamingWithDevicePolicy({
        runtime,
        methodName: 'session.tabs.subscribe',
        params: { worktree: 'branch:release' },
        policy: EXCLUDE_POLICY,
        emit: (chunk) => emitted.push(chunk),
        invoke: async (filteredEmit, effectiveParams) => {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
          const p = effectiveParams as { worktree: string; approvedHostId?: 'local' }
          expect(p.worktree).toBe('id:repo-shared::/shared/tree')
          expect(p.approvedHostId).toBe('local')
          currentRows = [sshRow]
          return await subscribeMethod.handler(
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
            p as never,
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
            {
              runtime,
              connectionId: 'conn-1',
              requestId: 'req-1',
              devicePolicy: guards
            } as never,
            filteredEmit
          )
        }
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(registerCleanupSpy).not.toHaveBeenCalled()
    expect(listMobileSessionTabsSpy).not.toHaveBeenCalled()
    expect(onChangedSpy).not.toHaveBeenCalled()
    expect(emitted).toEqual([])
  })

  it('rejects removal target re-verification when caller passes local hostId for an SSH-owned or conflicted target', async () => {
    const store = makeStore()
    const sshRepo = store.getRepos()[1]!
    const localRepo = store.getRepos()[0]!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
    const runtime = {
      bots: { list: () => [] },
      readAgentWorkspaceSet: async () => null,
      requireStore: () => store
    } as unknown as OrcaRuntimeService
    const guards = createDeviceRpcContextGuards(runtime, EXCLUDE_POLICY)

    const sshOwnerTarget = {
      id: 'repo-ssh::/srv/tree',
      repoId: 'repo-ssh',
      path: '/srv/tree',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
      owner: { kind: 'resolved' as const, repo: sshRepo as never, ownerCount: 1 }
    }
    const sshRegisteredTarget = {
      id: 'repo-ssh::/srv/tree',
      repoId: 'repo-ssh',
      path: '/srv/tree',
      owner: { kind: 'missing' as const },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
      registered: { id: 'repo-ssh::/srv/tree', hostId: 'ssh:box-1' } as never
    }
    const conflictedTarget = {
      id: 'repo-local::/Users/me/local-app',
      repoId: 'repo-local',
      path: '/Users/me/local-app',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
      owner: { kind: 'resolved' as const, repo: localRepo as never, ownerCount: 1 },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
      registered: { id: 'repo-local::/Users/me/local-app', hostId: 'ssh:box-1' } as never
    }
    const missingOwnerTarget = {
      id: 'repo-ssh::/srv/tree',
      repoId: 'repo-ssh',
      path: '/srv/tree',
      owner: { kind: 'missing' as const }
    }

    for (const target of [
      sshOwnerTarget,
      sshRegisteredTarget,
      conflictedTarget,
      missingOwnerTarget
    ]) {
      await expect(
        assertWorktreeRemovalTargetAllowed(guards, target, 'local', runtime)
      ).rejects.toMatchObject({ code: 'forbidden' })
    }

    await expect(
      resolveGuardedWorktreeRemovalTarget(
        {
          runtime: {
            ...runtime,
            resolveWorktreeRemovalTarget: async () => sshOwnerTarget
          },
          devicePolicy: guards
        },
        'id:repo-ssh::/srv/tree',
        'local'
      )
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  async function openGuardedSessionTabsStream(options?: { sharedSshRepo?: boolean }) {
    const repoId = options?.sharedSshRepo ? 'repo-shared' : 'repo-local'
    const wtPath = options?.sharedSshRepo ? '/shared/tree' : '/Users/me/local-app'
    const localRepo = {
      id: repoId,
      path: wtPath,
      displayName: 'Local App',
      executionHostId: 'local' as const,
      connectionId: null
    }
    const sshRepo = {
      id: repoId,
      path: wtPath,
      displayName: 'SSH App',
      executionHostId: 'ssh:box-1' as const,
      connectionId: 'box-1'
    }
    const localRow = {
      id: `${repoId}::${wtPath}`,
      repoId,
      path: wtPath,
      branch: 'refs/heads/release',
      displayName: 'release',
      linkedIssue: null,
      hostId: 'local' as const
    }
    const sshRow = { ...localRow, hostId: 'ssh:box-1' as const }
    let currentRows: (typeof localRow | typeof sshRow)[] = [localRow]
    const cleanups = new Map<string, () => void>()
    const stopListeningSpy = vi.fn()
    const cleanupSpy = vi.fn((id: string) => {
      const fn = cleanups.get(id)
      cleanups.delete(id)
      fn?.()
    })
    const observeSpy = vi.fn()
    let onChangedListener: ((snapshot: unknown) => void) | undefined
    const store = {
      getRepos: () => (options?.sharedSshRepo ? [localRepo, sshRepo] : [localRepo]),
      getFolderWorkspaces: () => [],
      getProjectGroups: () => [],
      getProjectHostSetups: () => [],
      getProjects: () => [],
      getAllWorktreeMeta: () => ({})
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
    const runtime = {
      bots: { list: () => [] },
      readAgentWorkspaceSet: async () => null,
      requireStore: () => store,
      listResolvedWorktreesForAdmission: async () => currentRows,
      getTerminalPtyIdForHandle: (handle: string) =>
        handle === 'term-ssh-handle'
          ? 'ssh-pty'
          : handle === 'term-local-handle'
            ? 'local-pty'
            : null,
      getPtyExecutionHostMetadata: (ptyId: string) =>
        ptyId === 'ssh-pty' ? { executionHostId: 'ssh:box-1' } : { executionHostId: 'local' },
      parts: {
        host: { requireStore: () => store },
        bots: { records: { list: () => [] } },
        catalog: { readAgentWorkspaceSet: async () => null },
        records: {
          getTerminalPtyIdForHandle: (handle: string) =>
            handle === 'term-ssh-handle'
              ? 'ssh-pty'
              : handle === 'term-local-handle'
                ? 'local-pty'
                : null
        },
        launches: {
          getPtyExecutionHostMetadata: (ptyId: string) =>
            ptyId === 'ssh-pty' ? { executionHostId: 'ssh:box-1' } : { executionHostId: 'local' }
        },
        events: {
          subscriptions: {
            register: (id: string, fn: () => void) => {
              cleanups.set(id, fn)
            },
            cleanup: cleanupSpy
          },
          agentList: { subscribe: () => () => {} }
        },
        sidebar: { sidebarFacts: null },
        chats: { restoreStructuredAgentSessionTabs: async () => {} },
        tabs: {
          observeClientHostedPageSnapshots: observeSpy,
          forgetClientHostedPageObservation: vi.fn(),
          listMobileSessionTabs: async () => ({
            worktree: localRow.id,
            activeTabId: 'tab-local',
            tabs: [
              {
                type: 'terminal',
                id: 'tab-local',
                title: 'local-shell',
                parentTabId: 'tab-local',
                leafId: 'leaf-local',
                ptyId: 'local-pty',
                status: 'ready',
                terminal: 'term-local-handle',
                isActive: true
              }
            ]
          }),
          onMobileSessionTabsChanged: (listener: (snapshot: unknown) => void) => {
            onChangedListener = listener
            return stopListeningSpy
          }
        }
      }
    } as unknown as OrcaRuntimeService
    const guards = createDeviceRpcContextGuards(runtime, EXCLUDE_POLICY)
    const subscribeMethod = SESSION_TAB_METHODS.find((m) => m.name === 'session.tabs.subscribe')!
    const emitted: Record<string, unknown>[] = []
    await runStreamingWithDevicePolicy({
      runtime,
      methodName: 'session.tabs.subscribe',
      params: { worktree: 'branch:release' },
      policy: EXCLUDE_POLICY,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
      emit: (chunk) => emitted.push(chunk as Record<string, unknown>),
      invoke: async (filteredEmit, effectiveParams) =>
        subscribeMethod.handler(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
          effectiveParams as never,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
          { runtime, connectionId: 'conn-1', requestId: 'req-1', devicePolicy: guards } as never,
          filteredEmit
        )
    })
    return {
      localRow,
      sshRow,
      emitted,
      cleanupSpy,
      stopListeningSpy,
      observeSpy,
      setRows: (rows: (typeof localRow | typeof sshRow)[]) => {
        currentRows = rows
      },
      pushSnapshot: (snapshot: unknown) => onChangedListener!(snapshot)
    }
  }

  it('stops emitting and cleans up session.tabs.subscribe when same-ID catalog switches to SSH after initial snapshot', async () => {
    const h = await openGuardedSessionTabsStream({ sharedSshRepo: true })
    expect(h.emitted.map((f) => f.type)).toEqual(['snapshot'])

    h.setRows([h.sshRow])
    h.pushSnapshot({
      worktree: h.sshRow.id,
      activeTabId: 'tab-ssh',
      tabs: [
        {
          type: 'terminal',
          id: 'tab-ssh',
          title: 'Remote Prod Shell',
          parentTabId: 'tab-ssh',
          leafId: 'leaf-ssh',
          ptyId: 'ssh-pty',
          isActive: true
        }
      ]
    })
    await vi.waitFor(() => {
      expect(h.cleanupSpy).toHaveBeenCalledTimes(1)
      expect(h.stopListeningSpy).toHaveBeenCalledTimes(1)
    })

    expect(h.emitted.some((f) => f.type === 'updated')).toBe(false)
    expect(JSON.stringify(h.emitted)).not.toContain('Remote Prod Shell')
    expect(JSON.stringify(h.emitted)).not.toContain('ssh-pty')
    expect(h.observeSpy).toHaveBeenCalledTimes(1)

    // Even if catalog flips back to local later, the terminated subscription emits nothing more.
    h.setRows([h.localRow])
    h.pushSnapshot({ worktree: h.localRow.id, activeTabId: 'tab-local', tabs: [] })
    await Promise.resolve()
    await Promise.resolve()
    expect(h.emitted.some((f) => f.type === 'updated')).toBe(false)
  })

  it('stops emitting and cleans up session.tabs.subscribe when a post-snapshot update adds a remote SSH PTY', async () => {
    const h = await openGuardedSessionTabsStream()
    h.pushSnapshot({
      worktree: h.localRow.id,
      activeTabId: 'tab-local',
      tabs: [
        {
          type: 'terminal',
          id: 'tab-local',
          title: 'local-shell-renamed',
          parentTabId: 'tab-local',
          leafId: 'leaf-local',
          ptyId: 'local-pty',
          status: 'ready',
          terminal: 'term-local-handle',
          isActive: true
        }
      ]
    })
    h.pushSnapshot({
      worktree: h.localRow.id,
      activeTabId: 'tab-ssh',
      tabs: [
        {
          type: 'terminal',
          id: 'tab-local',
          title: 'local-shell-renamed',
          parentTabId: 'tab-local',
          leafId: 'leaf-local',
          ptyId: 'local-pty',
          status: 'ready',
          terminal: 'term-local-handle',
          isActive: false
        },
        {
          type: 'terminal',
          id: 'tab-ssh',
          title: 'prod@box-1',
          parentTabId: 'tab-ssh',
          leafId: 'leaf-ssh',
          ptyId: 'ssh-pty',
          isActive: true
        }
      ]
    })
    await vi.waitFor(() => {
      expect(h.cleanupSpy).toHaveBeenCalledTimes(1)
      expect(h.stopListeningSpy).toHaveBeenCalledTimes(1)
    })

    expect(h.emitted.filter((f) => f.type === 'updated')).toHaveLength(1)
    expect(JSON.stringify(h.emitted)).toContain('local-shell-renamed')
    expect(JSON.stringify(h.emitted)).not.toContain('prod@box-1')
    expect(JSON.stringify(h.emitted)).not.toContain('ssh-pty')
  })

  it('rejects real-projection tab.terminal resolving to ssh:box-1 when ptyId is missing', async () => {
    const h = await openGuardedSessionTabsStream()
    h.pushSnapshot({
      worktree: h.localRow.id,
      activeTabId: 'tab-ssh',
      tabs: [
        {
          type: 'terminal',
          id: 'tab-ssh',
          title: 'ssh-missing-ptyid',
          parentTabId: 'tab-ssh',
          leafId: 'leaf-ssh',
          status: 'ready',
          terminal: 'term-ssh-handle',
          isActive: true
        }
      ]
    })
    await vi.waitFor(() => {
      expect(h.cleanupSpy).toHaveBeenCalledTimes(1)
      expect(h.stopListeningSpy).toHaveBeenCalledTimes(1)
    })

    expect(h.emitted.some((f) => f.type === 'updated')).toBe(false)
    expect(JSON.stringify(h.emitted)).not.toContain('ssh-missing-ptyid')
    expect(JSON.stringify(h.emitted)).not.toContain('term-ssh-handle')
  })

  it('rejects real-projection tab.terminal resolving to ssh:box-1 even when ptyId holds stale local-pty', async () => {
    const h = await openGuardedSessionTabsStream()
    h.pushSnapshot({
      worktree: h.localRow.id,
      activeTabId: 'tab-ssh',
      tabs: [
        {
          type: 'terminal',
          id: 'tab-ssh',
          title: 'ssh-stale-local-ptyid',
          parentTabId: 'tab-ssh',
          leafId: 'leaf-ssh',
          ptyId: 'local-pty',
          status: 'ready',
          terminal: 'term-ssh-handle',
          isActive: true
        }
      ]
    })
    await vi.waitFor(() => {
      expect(h.cleanupSpy).toHaveBeenCalledTimes(1)
      expect(h.stopListeningSpy).toHaveBeenCalledTimes(1)
    })

    expect(h.emitted.some((f) => f.type === 'updated')).toBe(false)
    expect(JSON.stringify(h.emitted)).not.toContain('ssh-stale-local-ptyid')
    expect(JSON.stringify(h.emitted)).not.toContain('term-ssh-handle')
  })
})
