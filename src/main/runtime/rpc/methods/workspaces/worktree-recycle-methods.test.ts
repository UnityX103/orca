import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../shared/remote-runtime/cli-agent-caller-capability'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { Store } from '../../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../../orca-runtime'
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
})
