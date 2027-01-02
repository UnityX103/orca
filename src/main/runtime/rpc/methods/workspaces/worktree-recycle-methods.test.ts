import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../shared/remote-runtime/cli-agent-caller-capability'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
  WorktreeRecycleHostOccupancyError,
  type WorktreeRecycleHostOccupancy
} from '../../../../../shared/worktree/recycle/worktree-recycle-occupancy'
import { PrepareEjectError } from '../../../../../shared/worktree/recycle/worktree-prepare-eject-types'
import { Store } from '../../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../../../persistence/persistence-test-harness'
import { registerWorktreeRecycleHandlers } from '../../../../ipc/worktrees/recycle/register-worktree-recycle-handlers'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../../callers/rpc-caller-identity'
import { RpcDispatcher } from '../../dispatcher'
import type { RpcDispatchStreamingOptions } from '../../dispatch/dispatcher-stream-options'
import { WORKTREE_RECYCLE_METHODS } from './worktree-recycle-methods'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const paired = { kind: 'runtime-paired', grants: [] } as const
const person = [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
const ruleHash = 'a'.repeat(64)

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-worktree-recycle-rpc-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})

const recycleParams = {
  worktreeId: 'repo-1::/worktrees/demo',
  hostId: 'runtime:env-1',
  expectedInstanceId: 'inst-1',
  expectedRuleHash: ruleHash
}

describe('worktree.recycle RPC caller authorization', () => {
  it('allows local owner and paired desktop person while rejecting CLI agents, browsers, phones, teammates, and plugins', async () => {
    const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
    store.addRepo({
      id: 'repo-1',
      path: '/repo',
      displayName: 'repo',
      badgeColor: '#000000',
      addedAt: 1,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    const runtime = new OrcaRuntimeService(store)
    const recycleManagedWorktree = vi.spyOn(runtime, 'recycleManagedWorktree').mockResolvedValue({
      worktreeId: 'repo-1::/worktrees/demo',
      clean: [],
      pool: { enabled: true, limit: 2, excess: 0, directories: [], suggested: [] }
    })
    const dispatcher = new RpcDispatcher({ runtime, methods: WORKTREE_RECYCLE_METHODS })
    const call = (options?: RpcDispatchStreamingOptions) =>
      dispatcher.dispatch(
        { id: 'req-1', authToken: 'test', method: 'worktree.recycle', params: recycleParams },
        options
      )

    const blocked: Record<string, RpcDispatchStreamingOptions> = {
      'paired CLI agent': {
        callerScope: paired,
        pairedDeviceId: 'desktop-1',
        clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
      },
      'paired CLI claiming person': {
        callerScope: paired,
        pairedDeviceId: 'desktop-1',
        clientCapabilities: [...person, CLI_AGENT_CALLER_CLIENT_CAPABILITY]
      },
      'paired client without person capability': {
        callerScope: paired,
        pairedDeviceId: 'desktop-1'
      },
      'paired browser': {
        callerScope: { ...paired, browser: true },
        pairedDeviceId: 'browser-1',
        clientCapabilities: person
      },
      mobile: {
        callerScope: { kind: 'mobile' },
        pairedDeviceId: 'phone-1',
        clientKind: 'mobile'
      },
      'bot-share teammate': {
        callerScope: { kind: 'bot-share', botId: 'bot-1', accountId: 'acct-1' },
        pairedDeviceId: 'teammate-1',
        clientCapabilities: person
      },
      plugin: {
        callerScope: paired,
        pairedDeviceId: 'desktop-1',
        clientCapabilities: person,
        plugin: { key: 'test-plugin', name: 'Test Plugin' }
      }
    }

    for (const [label, options] of Object.entries(blocked)) {
      await expect(call(options), label).resolves.toMatchObject({
        ok: false,
        error: { code: 'forbidden' }
      })
    }
    expect(recycleManagedWorktree).not.toHaveBeenCalled()

    await expect(
      call({ callerScope: paired, pairedDeviceId: 'desktop-1', clientCapabilities: person })
    ).resolves.toMatchObject({ ok: true })
    expect(recycleManagedWorktree).toHaveBeenCalledWith({
      ...recycleParams,
      hostId: LOCAL_EXECUTION_HOST_ID
    })

    await expect(call()).resolves.toMatchObject({ ok: true })
    expect(recycleManagedWorktree).toHaveBeenCalledTimes(2)
  })

  it('restricts terminateOccupancyApproval to local desktop and paired desktop person callers', async () => {
    const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
    store.addRepo({
      id: 'repo-1',
      path: '/repo',
      displayName: 'repo',
      badgeColor: '#000000',
      addedAt: 1,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    const runtime = new OrcaRuntimeService(store)
    const recycleManagedWorktree = vi.spyOn(runtime, 'recycleManagedWorktree').mockResolvedValue({
      worktreeId: 'repo-1::/worktrees/demo',
      clean: [],
      pool: { enabled: true, limit: 2, excess: 0, directories: [], suggested: [] }
    })
    const dispatcher = new RpcDispatcher({ runtime, methods: WORKTREE_RECYCLE_METHODS })
    const terminateParams = {
      ...recycleParams,
      terminateOccupancyApproval: {
        token: 'b'.repeat(64),
        processes: [{ pid: 51656, name: 'dotnet' }]
      }
    }
    const call = (options?: RpcDispatchStreamingOptions) =>
      dispatcher.dispatch(
        { id: 'req-2', authToken: 'test', method: 'worktree.recycle', params: terminateParams },
        options
      )

    const blocked: Record<string, RpcDispatchStreamingOptions | undefined> = {
      'default local CLI fallback': undefined,
      'explicit local CLI caller': { caller: LOCAL_CLI_RPC_CALLER, callerScope: { kind: 'owner' } },
      'paired CLI agent': {
        callerScope: paired,
        pairedDeviceId: 'desktop-1',
        clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
      },
      'paired CLI claiming person': {
        callerScope: paired,
        pairedDeviceId: 'desktop-1',
        clientCapabilities: [...person, CLI_AGENT_CALLER_CLIENT_CAPABILITY]
      },
      'paired browser': {
        callerScope: { ...paired, browser: true },
        pairedDeviceId: 'browser-1',
        clientCapabilities: person
      },
      'mobile scope': {
        callerScope: { kind: 'mobile' },
        pairedDeviceId: 'phone-1',
        clientKind: 'mobile'
      },
      'paired device with mobile clientKind': {
        callerScope: paired,
        pairedDeviceId: 'phone-2',
        clientKind: 'mobile',
        clientCapabilities: person
      },
      'bot-share teammate': {
        callerScope: { kind: 'bot-share', botId: 'bot-1', accountId: 'acct-1' },
        pairedDeviceId: 'teammate-1',
        clientCapabilities: person
      },
      'desktop plugin': {
        caller: DESKTOP_RPC_CALLER,
        callerScope: { kind: 'owner' },
        plugin: { key: 'test-plugin', name: 'Test Plugin' }
      }
    }

    for (const [label, options] of Object.entries(blocked)) {
      await expect(call(options), label).resolves.toMatchObject({
        ok: false,
        error: { code: 'forbidden' }
      })
    }
    const recycleMethod = WORKTREE_RECYCLE_METHODS.find((m) => m.name === 'worktree.recycle')!
    expect(() =>
      recycleMethod.handler(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by worktree.recycle handler.
        terminateParams as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only RpcCallContext fields read by worktree.recycle handler.
        {
          runtime,
          requestId: 'req-orch-1',
          caller: DESKTOP_RPC_CALLER,
          callerScope: { kind: 'owner' },
          orchestrationCaller: { kind: 'worker', runId: 'r1', taskId: 't1', dispatchId: 'd1' }
        } as never
      )
    ).toThrow('Only a desktop user')
    expect(() =>
      recycleMethod.handler(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by worktree.recycle handler.
        terminateParams as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only RpcCallContext fields read by worktree.recycle handler.
        {
          runtime,
          requestId: 'req-orch-2',
          caller: { kind: 'paired-device', deviceId: 'desktop-1' },
          callerScope: paired,
          clientCapabilities: person,
          orchestrationCaller: { kind: 'worker', runId: 'r1', taskId: 't1', dispatchId: 'd1' }
        } as never
      )
    ).toThrow('Only a desktop user')
    expect(recycleManagedWorktree).not.toHaveBeenCalled()

    await expect(
      call({ caller: DESKTOP_RPC_CALLER, callerScope: { kind: 'owner' } })
    ).resolves.toMatchObject({ ok: true })
    await expect(
      call({ callerScope: paired, pairedDeviceId: 'desktop-1', clientCapabilities: person })
    ).resolves.toMatchObject({ ok: true })
    expect(recycleManagedWorktree).toHaveBeenCalledTimes(2)
  })

  it('preserves WorktreeRecycleHostOccupancyError data in RPC responses and IPC replies while rejecting invalid IPC args', async () => {
    const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
    store.addRepo({
      id: 'repo-1',
      path: '/repo',
      displayName: 'repo',
      badgeColor: '#000000',
      addedAt: 1,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    const runtime = new OrcaRuntimeService(store)
    const occupancy: WorktreeRecycleHostOccupancy = {
      kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
      path: '/worktrees/demo',
      processes: [{ pid: 51656, name: 'dotnet' }],
      canTerminate: true,
      approvalToken: 'c'.repeat(64)
    }
    vi.spyOn(runtime, 'recycleManagedWorktree').mockRejectedValue(
      new WorktreeRecycleHostOccupancyError(
        'A host process still has an open file or working directory in /worktrees/demo: dotnet (PID 51656).',
        occupancy
      )
    )

    const dispatcher = new RpcDispatcher({ runtime, methods: WORKTREE_RECYCLE_METHODS })
    const rpcReply = await dispatcher.dispatch(
      { id: 'req-3', authToken: 'test', method: 'worktree.recycle', params: recycleParams },
      { callerScope: paired, pairedDeviceId: 'desktop-1', clientCapabilities: person }
    )
    expect(rpcReply).toMatchObject({
      ok: false,
      error: {
        code: 'runtime_error',
        data: occupancy
      }
    })

    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const send = vi.fn()
    registerWorktreeRecycleHandlers(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only runtime and mainWindow used by registerWorktreeRecycleHandlers.
      {
        runtime,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only BrowserWindow methods read by handler registration.
        mainWindow: {
          isDestroyed: () => false,
          webContents: { send }
        } as never
      } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double captures ipcMain.handle registrations.
      {
        handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
          handlers.set(channel, handler)
        }
      } as never
    )
    const recycleHandler = handlers.get('worktrees:recycle')!
    await expect(
      recycleHandler(null, {
        ...recycleParams,
        terminateOccupancyApproval: { token: 'not-a-valid-hex-token', processes: [] }
      })
    ).rejects.toThrow()

    const ipcReply = await recycleHandler(null, recycleParams)
    expect(ipcReply).toEqual({
      occupancyRefused: occupancy,
      message:
        'A host process still has an open file or working directory in /worktrees/demo: dotnet (PID 51656).'
    })
    expect(send).not.toHaveBeenCalled()
  })

  it('restricts worktree.prepareEject strictly to local owner, preserves structured error codes, and sanitizes process names', async () => {
    const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
    store.addRepo({
      id: 'repo-1',
      path: '/repo',
      displayName: 'repo',
      badgeColor: '#000000',
      addedAt: 1,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    const runtime = new OrcaRuntimeService(store)
    const prepareEjectSpy = vi.spyOn(runtime, 'prepareEjectExternalPool').mockResolvedValue({
      mode: 'preview',
      planId: 'plan-1',
      token: 't'.repeat(48),
      expiresAt: Date.now() + 60_000,
      mountEpoch: 1,
      volume: {
        volumeUuid: 'VOL-UUID-1',
        mountPath: '/Volumes/WorkSSD',
        hasOtherMountedVolumesOnSameDisk: false,
        otherMountedVolumePaths: [],
        state: 'online',
        mountEpoch: 1
      },
      pools: [],
      workspaces: [
        {
          worktreeId: 'repo-1::/Volumes/WorkSSD/pool/reuse-workspace-1',
          repoId: 'repo-1',
          repoDisplayName: 'repo',
          displayName: 'demo',
          poolId: 'p1',
          slotId: 'reuse-workspace-1',
          path: '/Volumes/WorkSSD/pool/reuse-workspace-1',
          branch: 'refs/heads/main',
          head: 'a'.repeat(40),
          stagedFiles: [],
          unstagedFiles: [],
          untrackedFiles: [],
          ignoredCachePaths: [],
          conflicted: false,
          unsavedWindows: [],
          occupyingProcesses: [{ pid: 99, name: 'x'.repeat(120) }],
          occupancyUnknown: false,
          orchestrationHold: false,
          gitStatusUnknown: false,
          defaultAction: 'keep-offline',
          canMarkDoneRecycle: false,
          canCommitAndPush: false,
          blockedReasons: [],
          snapshotDigest: 'd'.repeat(64)
        }
      ],
      warnings: [],
      callerCwdOnTargetVolume: false
    })
    const dispatcher = new RpcDispatcher({ runtime, methods: WORKTREE_RECYCLE_METHODS })
    const call = (options?: RpcDispatchStreamingOptions) =>
      dispatcher.dispatch(
        {
          id: 'req-eject',
          authToken: 'test',
          method: 'worktree.prepareEject',
          params: { mode: 'preview', repoId: 'repo-1' }
        },
        options
      )

    const blocked: Record<string, RpcDispatchStreamingOptions> = {
      'paired desktop person': {
        callerScope: paired,
        pairedDeviceId: 'desktop-1',
        clientCapabilities: person
      },
      mobile: {
        callerScope: { kind: 'mobile' },
        pairedDeviceId: 'phone-1',
        clientKind: 'mobile'
      },
      teammate: {
        callerScope: { kind: 'bot-share', botId: 'bot-1', accountId: 'acct-1' },
        pairedDeviceId: 'teammate-1',
        clientCapabilities: person
      },
      plugin: {
        caller: DESKTOP_RPC_CALLER,
        callerScope: { kind: 'owner' },
        plugin: { key: 'p', name: 'P' }
      }
    }
    for (const [label, options] of Object.entries(blocked)) {
      await expect(call(options), label).resolves.toMatchObject({
        ok: false,
        error: { code: 'forbidden' }
      })
    }
    expect(prepareEjectSpy).not.toHaveBeenCalled()

    const localOk = await call({ caller: DESKTOP_RPC_CALLER, callerScope: { kind: 'owner' } })
    expect(localOk).toMatchObject({ ok: true })
    if (localOk.ok) {
      const preview = localOk.result as { workspaces: { occupyingProcesses: { name: string }[] }[] }
      expect(preview.workspaces[0]?.occupyingProcesses[0]?.name.length).toBe(64)
    }

    // Structured PrepareEjectError maps directly to its typed RPC error code.
    prepareEjectSpy.mockRejectedValueOnce(
      new PrepareEjectError('prepare_eject_stale', 'Plan expired')
    )
    await expect(
      call({ caller: LOCAL_CLI_RPC_CALLER, callerScope: { kind: 'owner' } })
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'prepare_eject_stale' }
    })
  })
})
