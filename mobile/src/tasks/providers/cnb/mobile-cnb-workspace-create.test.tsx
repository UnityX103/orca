import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_LAUNCH_DRAFT_PROMPT_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SETUP_TRUST_MISMATCH_RUNTIME_CAPABILITY
} from '../../../../../src/shared/agent-launch/contracts/agent-launch-runtime-capability'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import {
  closeMobileNativeChatTabDraft,
  useMobileNativeChatDraft
} from '../../../session/native-chat/composer/drafts/mobile-native-chat-draft-store'
import { mobileNativeChatScopeKey } from '../../../session/native-chat/conversation/mobile-native-chat-scope-key'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { ActionableTaskItem } from '../../mobile-tasks-project-workspace-types'
import { useMobileTasksWorkspaceCreateActions } from '../../workspace-creation/use-mobile-tasks-workspace-create-actions'

vi.mock('react-native', () => ({}))
vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } =
    await import('../../../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})
vi.mock('../../../device-store/device-store', () => ({
  processDeviceStore: () => ({
    read: async () => ({ status: 'ok', values: [null] })
  })
}))
vi.mock('../../../platform/haptics/haptics', () => ({
  triggerError: () => {},
  triggerSuccess: () => {}
}))

const HOST_ID = 'host-1'
const DRAFT_LAUNCH_CAPABILITIES = [
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SETUP_TRUST_MISMATCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_DRAFT_PROMPT_RUNTIME_CAPABILITY
]

const cnbIssueItem: Extract<ActionableTaskItem, { provider: 'cnb' }> = {
  key: 'cnb:repo-cnb:issue:77',
  provider: 'cnb',
  title: 'Repair CNB mobile sync',
  subtitle: 'team/app · #77',
  status: 'open',
  updatedAt: '2026-12-15T00:00:00Z',
  source: {
    id: 'cnb:repo-cnb:issue:77',
    type: 'issue',
    number: 77,
    title: 'Repair CNB mobile sync',
    state: 'open',
    url: 'https://cnb.cool/team/app/-/issues/77',
    labels: ['bug'],
    updatedAt: '2026-12-15T00:00:00Z',
    author: 'alice',
    repoId: 'repo-cnb',
    repoName: 'team/app',
    repoSlug: 'team/app'
  }
}

const cnbPrItem: Extract<ActionableTaskItem, { provider: 'cnb' }> = {
  key: 'cnb:repo-cnb:pr:12',
  provider: 'cnb',
  title: 'Refactor auth middleware',
  subtitle: 'team/app · #12',
  status: 'open',
  updatedAt: '2026-12-15T00:00:00Z',
  source: {
    id: 'cnb:repo-cnb:pr:12',
    type: 'pr',
    number: 12,
    title: 'Refactor auth middleware',
    state: 'open',
    url: 'https://cnb.cool/team/app/-/pulls/12',
    labels: [],
    updatedAt: '2026-12-15T00:00:00Z',
    author: 'bob',
    branchName: 'feat/auth-refactor',
    baseRefName: 'main',
    repoId: 'repo-cnb',
    repoName: 'team/app',
    repoSlug: 'team/app'
  }
}

type CreateModel = Parameters<typeof useMobileTasksWorkspaceCreateActions>[0]
let root: ReactTestRenderer | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
  for (const worktreeId of ['wt-cnb-issue', 'wt-cnb-pr']) {
    const scope = mobileNativeChatScopeKey(HOST_ID, worktreeId, 'agent-session:sess-cnb')
    if (scope) {
      closeMobileNativeChatTabDraft(scope)
    }
  }
})

function readStoredDraft(scope: string): string {
  let text = ''
  let probe: ReactTestRenderer | null = null
  function Probe() {
    text = useMobileNativeChatDraft(scope)
    return null
  }
  act(() => {
    probe = create(<Probe />)
  })
  act(() => {
    probe?.unmount()
  })
  return text
}

function mountCreateActions(overrides: {
  client: RpcClient
  onPush: (href: string) => void
  onError?: (message: string) => void
}) {
  const noop = () => {}
  const repo = { id: 'repo-cnb', displayName: 'team/app', path: '/tmp/team-app' }
  let actions!: ReturnType<typeof useMobileTasksWorkspaceCreateActions>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply the slice of WorkspaceSshStateModel read by useMobileTasksWorkspaceCreateActions.
  const model = {
    client: overrides.client,
    hostCapabilities: DRAFT_LAUNCH_CAPABILITIES,
    hostId: HOST_ID,
    repos: [repo],
    tasksSupported: true,
    taskStateHydrated: true,
    runtimeTaskSettings: { defaultTuiAgent: 'claude', disabledTuiAgents: [] },
    trustedOrcaHooks: {},
    workspaceDetectedAgentIds: new Set(['claude']),
    form: { lastAutoName: '' },
    updateForm: noop,
    clearItemFailure: noop,
    ensureWorkspaceSshReady: async () => {},
    getWorkspaceTargetRepo: () => repo,
    resolveCreateSetupDecision: async () => ({
      kind: 'decision' as const,
      decision: 'inherit' as const
    }),
    router: { push: overrides.onPush },
    setActionItem: noop,
    setCreatingKey: noop,
    setError: overrides.onError ?? noop,
    setMergeMethodTaskItem: noop,
    setOrcaYamlTrustPrompt: noop,
    setPendingHostedMerge: noop,
    setPendingHostedStateChange: noop,
    setRuntimeTaskSettings: noop,
    setSetupPrompt: noop,
    setWorkspaceRepoPickerItem: noop
  } as unknown as CreateModel
  function Harness() {
    actions = useMobileTasksWorkspaceCreateActions(model)
    return null
  }
  act(() => {
    root = create(<Harness />)
  })
  return actions
}

function structuredLaunchReply(worktreeId: string) {
  return {
    id: '3',
    ok: true as const,
    result: {
      worktreeId,
      outcome: {
        kind: 'structured',
        sessionId: 'sess-cnb',
        handle: 'agent-session:sess-cnb',
        tabId: 'agent-session:sess-cnb'
      },
      receipt: {
        mode: 'structured',
        preferred: 'structured',
        reason: 'user_default',
        detail: 'Started a structured chat session.'
      },
      prompt: { delivery: 'draft', outcome: 'not-delivered' }
    }
  }
}

describe('CNB mobile tasks fix workflow creation', () => {
  it('creates a linked CNB issue worktree, seeds draft prompt, and navigates to session', async () => {
    const calls: { method: string; params: unknown }[] = []
    const navigated: string[] = []
    const client: RpcClient = {
      ...createFakeRpcClient(),
      sendRequest: async (method, params) => {
        calls.push({ method, params })
        if (method === 'settings.get') {
          return {
            id: '1',
            ok: true,
            result: { settings: { defaultTuiAgent: 'claude', disabledTuiAgents: [] } }
          }
        }
        if (method === 'repo.hooks') {
          return {
            id: '2',
            ok: true,
            result: {
              hasHooksFile: false,
              hooks: null,
              setupRunPolicy: 'run-by-default',
              source: null
            }
          }
        }
        if (method === 'agent.launchReplay') {
          return structuredLaunchReply('wt-cnb-issue')
        }
        throw new Error(`Unexpected RPC method: ${method}`)
      }
    }

    const actions = mountCreateActions({ client, onPush: (href) => navigated.push(href) })
    await act(async () => {
      await actions.createWorkspace({ item: cnbIssueItem, agentOverride: 'claude' })
    })

    const launchCall = calls.find((entry) => entry.method === 'agent.launchReplay')
    expect(launchCall?.params).toMatchObject({
      agent: 'claude',
      prompt: { text: cnbIssueItem.source.url, delivery: 'draft' },
      target: {
        kind: 'create-worktree',
        create: {
          repo: 'id:repo-cnb',
          linkedWorkItem: {
            provider: 'cnb',
            type: 'issue',
            repoId: 'repo-cnb',
            number: 77,
            title: 'Repair CNB mobile sync',
            url: cnbIssueItem.source.url
          }
        }
      }
    })
    const scope = mobileNativeChatScopeKey(HOST_ID, 'wt-cnb-issue', 'agent-session:sess-cnb')
    expect(scope && readStoredDraft(scope)).toBe(cnbIssueItem.source.url)
    expect(navigated[0]).toContain('/h/host-1/session/wt-cnb-issue')
  })

  it('resolves CNB PR base via cnb.resolvePrBase before creating worktree', async () => {
    const calls: { method: string; params: unknown }[] = []
    const navigated: string[] = []
    const client: RpcClient = {
      ...createFakeRpcClient(),
      sendRequest: async (method, params) => {
        calls.push({ method, params })
        if (method === 'settings.get') {
          return {
            id: '1',
            ok: true,
            result: { settings: { defaultTuiAgent: 'claude', disabledTuiAgents: [] } }
          }
        }
        if (method === 'cnb.resolvePrBase') {
          return {
            id: '2',
            ok: true,
            result: {
              baseBranch: 'origin/feat/auth-refactor',
              compareBaseRef: 'refs/remotes/origin/main',
              pushTarget: { remoteName: 'origin', branchName: 'feat/auth-refactor' }
            }
          }
        }
        if (method === 'repo.hooks') {
          return {
            id: '3',
            ok: true,
            result: {
              hasHooksFile: false,
              hooks: null,
              setupRunPolicy: 'run-by-default',
              source: null
            }
          }
        }
        if (method === 'agent.launchReplay') {
          return structuredLaunchReply('wt-cnb-pr')
        }
        throw new Error(`Unexpected RPC method: ${method}`)
      }
    }

    const actions = mountCreateActions({ client, onPush: (href) => navigated.push(href) })
    await act(async () => {
      await actions.createWorkspace({ item: cnbPrItem, agentOverride: 'claude' })
    })

    const prBaseCall = calls.find((entry) => entry.method === 'cnb.resolvePrBase')
    expect(prBaseCall?.params).toEqual({
      repo: 'id:repo-cnb',
      prNumber: 12,
      headRefName: 'feat/auth-refactor',
      baseRefName: 'main'
    })
    const launchCall = calls.find((entry) => entry.method === 'agent.launchReplay')
    expect(launchCall?.params).toMatchObject({
      target: {
        kind: 'create-worktree',
        create: {
          repo: 'id:repo-cnb',
          baseBranch: 'origin/feat/auth-refactor',
          pushTarget: { remoteName: 'origin', branchName: 'feat/auth-refactor' },
          linkedWorkItem: {
            provider: 'cnb',
            type: 'pr',
            repoId: 'repo-cnb',
            number: 12,
            title: 'Refactor auth middleware',
            url: cnbPrItem.source.url
          }
        }
      }
    })
    expect(navigated[0]).toContain('/h/host-1/session/wt-cnb-pr')
  })
})
