import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { getProjectIdentityKey } from '../../../../../shared/project/host-setup/project-host-setup-projection'
import type { WorktreeCreationRequest } from './pending-worktree-creation'

type MockStoreState = {
  repos: Repo[]
  pendingWorktreeCreations: Record<string, unknown>
  activePendingCreationId: string
  updatePendingWorktreeCreation: (...args: unknown[]) => unknown
}

const { prepareTarget, updatePending, state } = vi.hoisted(() => {
  const updatePending = vi.fn()
  const state: MockStoreState = {
    repos: [],
    pendingWorktreeCreations: {},
    activePendingCreationId: 'create-1',
    updatePendingWorktreeCreation: updatePending
  }
  return { prepareTarget: vi.fn(), updatePending, state }
})

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => state } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/runtime/ephemeral-vm/ephemeral-vm-workspace-target', () => ({
  prepareEphemeralVmWorkspaceTarget: prepareTarget
}))

import { prepareRequestForCreate } from './ephemeral-vm-worktree-creation'

function request(projectId: string): WorktreeCreationRequest {
  return {
    repoId: 'repo-1',
    name: 'feature',
    setupDecision: 'skip',
    agent: null,
    pendingFirstAgentMessageRename: false,
    note: '',
    startupPlan: null,
    quickPrompt: '',
    quickTelemetry: null,
    ephemeralVmRecipe: { sourceRepoId: 'repo-1', recipeId: 'sandbox', projectId }
  }
}

describe('prepareRequestForCreate', () => {
  beforeEach(() => {
    prepareTarget
      .mockReset()
      .mockResolvedValue({ ok: false, error: 'provision failed', stderr: '' })
    updatePending.mockReset()
    state.repos = [
      {
        id: 'repo-1',
        path: '/src/app',
        displayName: 'app',
        badgeColor: '',
        addedAt: 1,
        gitRemoteIdentity: null
      }
    ]
    state.pendingWorktreeCreations = { 'create-1': {} }
    vi.stubGlobal('window', { api: { ephemeralVm: {} } })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('rejects a host-local project before provisioning a VM it could never register', async () => {
    await expect(prepareRequestForCreate('create-1', request('repo:repo-1'))).resolves.toBeNull()

    expect(prepareTarget).not.toHaveBeenCalled()
    expect(updatePending).toHaveBeenCalledWith('create-1', {
      status: 'error',
      error: expect.stringContaining('network Git remote')
    })
  })

  it('reports a pending remote check instead of asking for a remote', async () => {
    state.repos = state.repos.map((repo) => ({ ...repo, gitRemoteIdentity: undefined }))

    await expect(prepareRequestForCreate('create-1', request('repo:repo-1'))).resolves.toBeNull()

    expect(prepareTarget).not.toHaveBeenCalled()
    expect(updatePending).toHaveBeenCalledWith('create-1', {
      status: 'error',
      error: expect.stringContaining('still checking')
    })
  })

  it('provisions when the source repo now resolves to GitHub despite a stale repo: recipe id', async () => {
    const [sourceRepo] = state.repos.map((repo) => ({
      ...repo,
      gitRemoteIdentity: {
        canonicalKey: 'github.com/team/app',
        remoteName: 'origin',
        remoteUrl: 'https://github.com/team/app.git'
      }
    }))
    state.repos = [sourceRepo]
    const githubProjectId = getProjectIdentityKey(sourceRepo)
    expect(githubProjectId).toMatch(/^github:/)

    await prepareRequestForCreate('create-1', request('repo:repo-1'))

    expect(prepareTarget).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: githubProjectId })
    )
  })

  it('provisions for a project keyed by a portable Git remote', async () => {
    await prepareRequestForCreate('create-1', request('git:example.com/team/app'))

    expect(prepareTarget).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'git:example.com/team/app' })
    )
  })

  it('picks a single English branch for provisioned-root Chinese workspaces and preserves the Chinese displayName', async () => {
    vi.stubGlobal('window', {
      api: {
        ephemeralVm: {},
        worktrees: {
          listRetiredNames: vi.fn().mockResolvedValue({ names: ['dolphin'], exhaustedTiers: 0 })
        }
      }
    })
    prepareTarget.mockResolvedValue({
      ok: true,
      runtimeId: 'vm-1',
      checkoutMode: 'provisioned-root',
      warnings: [],
      setup: {
        repo: { id: 'vm-repo', path: '/vm/app' },
        setup: { id: 'setup-1', projectId: 'git:example.com/team/app', hostId: 'vm-host' }
      }
    })
    const vmRequest: WorktreeCreationRequest = {
      ...request('git:example.com/team/app'),
      name: '纯中文工作区',
      ephemeralVmRecipe: {
        sourceRepoId: 'repo-1',
        recipeId: 'sandbox',
        projectId: 'git:example.com/team/app',
        checkoutMode: 'provisioned-root'
      }
    }

    const prepared = await prepareRequestForCreate('create-1', vmRequest)
    expect(prepared).not.toBeNull()
    const passedBranch = prepareTarget.mock.calls[0]?.[0]?.branch as string
    expect(passedBranch).toMatch(/^[a-z0-9][a-z0-9-]*$/)
    expect(passedBranch).not.toBe('dolphin')
    expect(prepareTarget).toHaveBeenCalledWith(
      expect.objectContaining({ branch: passedBranch, branchWasGenerated: true })
    )
    expect(prepared?.branchNameOverride).toBe(passedBranch)
    expect(prepared?.displayName).toBe('纯中文工作区')
    expect(prepared?.nameWasGenerated).toBe(true)
  })

  it('normalizes emoji names to ASCII shortcodes and does not leak provision listeners on create-exact rejection', async () => {
    const onProvisionEvent = vi.fn(() => vi.fn())
    vi.stubGlobal('window', {
      api: {
        ephemeralVm: { onProvisionEvent },
        worktrees: { listRetiredNames: vi.fn().mockResolvedValue({ names: [], exhaustedTiers: 0 }) }
      }
    })
    prepareTarget.mockResolvedValue({
      ok: true,
      runtimeId: 'vm-2',
      checkoutMode: 'provisioned-root',
      warnings: [],
      setup: {
        repo: { id: 'vm-repo', path: '/vm/app' },
        setup: { id: 'setup-1', projectId: 'git:example.com/team/app', hostId: 'vm-host' }
      }
    })
    const emojiRequest: WorktreeCreationRequest = {
      ...request('git:example.com/team/app'),
      name: '🚀 launch',
      ephemeralVmRecipe: {
        sourceRepoId: 'repo-1',
        recipeId: 'sandbox',
        projectId: 'git:example.com/team/app',
        checkoutMode: 'provisioned-root'
      }
    }
    const prepared = await prepareRequestForCreate('create-1', emojiRequest)
    expect(prepareTarget).toHaveBeenCalledWith(expect.objectContaining({ branch: 'rocket-launch' }))
    expect(prepared?.branchNameOverride).toBe('rocket-launch')

    onProvisionEvent.mockClear()
    prepareTarget.mockClear()
    const exactChinese: WorktreeCreationRequest = {
      ...emojiRequest,
      name: '中文精确分支',
      branchIntent: 'create-exact'
    }
    await expect(prepareRequestForCreate('create-1', exactChinese)).resolves.toBeNull()
    expect(onProvisionEvent).not.toHaveBeenCalled()
    expect(prepareTarget).not.toHaveBeenCalled()
  })
})
