import { fetchMissingCreateBase } from '../../../workspaces/creation/missing-create-base-fetch'
import { resolveLocalWorktreeCreateBase } from '../../../workspaces/creation/local-worktree-create-base'
import { mkdir, mkdtemp, realpath, unlink, writeFile } from 'node:fs/promises'

import { tmpdir } from 'node:os'

import { basename, join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { CreateWorktreeArgs } from '#shared/worktree/create-types'
import { resolveConfiguredGitPushTarget } from '#shared/git/remotes/git-push-target-resolution'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { addWorktree } from '../../../git/worktrees/creation/worktree-add'
import { switchBranchGuarded } from '../../../git/worktrees/checkout/branch-switch'
import { checkoutBranch } from '../../../git/worktrees/checkout/checkout'
import { getStatus } from '../../../git/source-control/status/status-read'
import { openWorktreeCreatePathClaim } from '../../../workspaces/creation/worktree-create-in-flight'
import {
  exactNameLateCollision,
  isRefusedWorktreeAdd
} from '../../../workspaces/creation/worktree-create-exact-name'
import { createWorktreeCreateTimingRecorder } from '../../../workspaces/creation/worktree-create-timing'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { runtimePathExists } from '../catalog/runtime-worktree-filesystem'
import {
  WORKTREE_CREATE_ENGLISH_BRANCH_REQUIRED_CODE,
  WorktreeCreateEnglishBranchRequiredError
} from '#shared/new-workspace/worktree-create-collision'
import { isGeneratedWorktreeCreateName } from '#shared/new-workspace/worktree-create-retry-policy'
import { WorktreeCreate } from '#shared/rpc-contract/workspaces/worktree-create-params'
import { buildManagedWorktreeCreateArgs } from '../../rpc/methods/workspaces/worktree-create-args'
import { RuntimeRemoteFetchController } from '../../repositories/runtime-remote-fetch-controller'
import { resolveRuntimeLocalWorktreeCreateBase } from './runtime-local-worktree-create-base'
import { createRuntimeLocalManagedWorktree } from './runtime-local-worktree-create'
import { resolveRuntimeLocalWorktreeCreateCandidate } from './runtime-local-worktree-create-candidate'

const roots: string[] = []
afterEach(async () => {
  await removeTempDirs(roots.splice(0))
})

async function git(cwd: string, ...argv: string[]): Promise<string> {
  return (await gitExecFileAsync(argv, { cwd })).stdout.trim()
}

async function fixture(
  remote = 'origin',
  prefix: { branchPrefix: string; branchPrefixCustom?: string } = { branchPrefix: '' },
  username = ''
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-branch-reuse-')))
  roots.push(root)
  await git(root, 'init', '--quiet', 'repo')
  const repoPath = join(root, 'repo')
  await git(repoPath, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  await git(repoPath, 'config', 'user.name', 'Branch Reuse Test')
  await git(repoPath, 'config', 'user.email', 'test@example.com')
  await git(repoPath, 'config', 'core.hooksPath', join(root, 'no-hooks'))
  await git(repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'base')
  const branch = 'feature/nested'
  const base = `refs/remotes/${remote}/${branch}`
  await git(repoPath, 'remote', 'add', remote, repoPath)
  await git(repoPath, 'update-ref', base, 'HEAD')
  const initialTip = await git(repoPath, 'rev-parse', 'HEAD')
  const remoteTrackingBase = await new RuntimeRemoteFetchController().resolveRemoteTrackingBase(
    repoPath,
    base
  )
  const repo: Repo = { id: 'repo', path: repoPath, displayName: 'Repo', badgeColor: '', addedAt: 0 }
  const workspaceRoot = join(root, 'workspaces')
  const settings = { workspaceDir: workspaceRoot, nestWorkspaces: false, ...prefix }
  const candidate = async (request: Partial<CreateWorktreeArgs> = {}) => {
    const pathClaim = openWorktreeCreatePathClaim()
    try {
      return await resolveRuntimeLocalWorktreeCreateCandidate({
        request: {
          repoSelector: repo.id,
          name: 'My workspace',
          baseBranch: base,
          branchNameOverride: branch,
          branchIntent: 'open-existing-v2',
          ...request
        },
        repo,
        settings,
        worktreePathSettings: settings,
        workspaceRoot,
        username,
        baseBranch: base,
        remoteTrackingBase,
        localWorktreeGitOptions: {},
        pathClaim
      })
    } finally {
      pathClaim.release()
    }
  }
  const create = async (request: Partial<CreateWorktreeArgs> = {}) => {
    const picked = await candidate(request)
    const addResult = await addWorktree(
      repoPath,
      picked.worktreePath,
      picked.branchName,
      base,
      true,
      false,
      {
        checkoutExistingBranch: picked.checkoutExistingBranch,
        trackRemoteBranch:
          (request.branchIntent ?? 'open-existing-v2') === 'open-existing-v2' &&
          !picked.checkoutExistingBranch,
        ...(remoteTrackingBase ? { remoteTrackingBase } : {})
      }
    )
    return { ...picked, addResult }
  }
  return {
    root,
    repoPath,
    branch,
    base,
    initialTip,
    workspaceRoot,
    candidate,
    create,
    remoteTrackingBase
  }
}

describe('explicit branch reuse with real Git', () => {
  it('creates an independent CNB issue branch when a derived namespace is occupied', async () => {
    const f = await fixture('origin', { branchPrefix: 'git-username' }, 'xpy')
    await git(f.repoPath, 'branch', 'XPY')
    const picked = await f.create({
      name: 'cnb',
      branchNameOverride: undefined,
      branchIntent: 'create-new',
      linkedWorkItem: {
        provider: 'cnb',
        type: 'issue',
        number: 138,
        title: 'CNB workspace',
        url: 'https://cnb.cool/team/repo/-/issues/138',
        repoId: 'repo'
      }
    })
    expect(picked.branchName).toBe('xpy-cnb')
    expect(await git(picked.worktreePath, 'branch', '--show-current')).toBe('xpy-cnb')
    expect(await git(f.repoPath, 'rev-parse', 'refs/heads/XPY')).toBe(f.initialTip)
  })

  it('would not reuse a dirty checkout and starts its new branch at the selected base', async () => {
    const f = await fixture()
    await git(f.repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'unrelated work')
    const oldHead = await git(f.repoPath, 'rev-parse', 'HEAD')
    const marker = join(f.repoPath, 'pending.txt')
    await writeFile(marker, 'unsaved work')
    const switchForIssue = () =>
      switchBranchGuarded(
        f.repoPath,
        { kind: 'new-clean', name: 'cnb-issue-138', startPoint: f.base },
        {},
        {
          getStatus: () => getStatus(f.repoPath, { includeLineStats: false }),
          getAgentBlocker: async () => null,
          checkout: (branch, creation) => checkoutBranch(f.repoPath, branch, {}, creation)
        }
      )
    await expect(switchForIssue()).rejects.toThrow('This workspace has pending changes')
    expect(await git(f.repoPath, 'branch', '--show-current')).toBe('main')
    expect(await git(f.repoPath, 'branch', '--list', 'cnb-issue-138')).toBe('')
    expect(await git(f.repoPath, 'status', '--porcelain')).toBe('?? pending.txt')
    await unlink(marker)
    await expect(switchForIssue()).resolves.toMatchObject({
      branch: 'cnb-issue-138',
      head: f.initialTip
    })
    expect(await git(f.repoPath, 'rev-parse', 'refs/heads/main')).toBe(oldHead)
  })

  it('preserves an old V1 remote pick when the same-name local branch has diverged', async () => {
    const f = await fixture()
    await git(f.repoPath, 'checkout', '--quiet', '-b', f.branch)
    await git(f.repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'local work')
    const localTip = await git(f.repoPath, 'rev-parse', 'HEAD')
    await git(f.repoPath, 'checkout', '--quiet', 'main')
    await git(f.repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'remote work')
    await git(f.repoPath, 'update-ref', f.base, 'HEAD')
    const remoteTip = await git(f.repoPath, 'rev-parse', f.base)
    const request = buildManagedWorktreeCreateArgs(
      WorktreeCreate.parse({
        repo: 'repo',
        name: 'Legacy workspace',
        branchNameOverride: f.branch,
        baseBranch: f.base,
        branchIntent: 'open-existing'
      }),
      {}
    )
    const picked = await f.create({
      name: request.name,
      branchNameOverride: request.branchNameOverride,
      branchIntent: request.branchIntent
    })
    expect(picked.branchName).toBe(`${f.branch}-2`)
    expect(picked.checkoutExistingBranch).toBe(false)
    expect(await git(picked.worktreePath, 'rev-parse', 'HEAD')).toBe(remoteTip)
    expect(await git(f.repoPath, 'rev-parse', `refs/heads/${f.branch}`)).toBe(localTip)
    expect(await git(f.repoPath, 'rev-parse', f.base)).toBe(remoteTip)
  })

  for (const alias of ['feature/NESTED', 'FEATURE/nested']) {
    it(`rejects a loose ref alias of a busy branch (${alias})`, async (context) => {
      const f = await fixture()
      const busy = join(f.root, 'external-workspace')
      await git(f.repoPath, 'worktree', 'add', '--no-track', '-b', f.branch, busy, f.base)
      try {
        await git(f.repoPath, 'rev-parse', '--verify', `refs/heads/${alias}`)
      } catch {
        context.skip()
        return
      }
      await expect(f.create({ branchNameOverride: alias })).rejects.toThrow(
        'Select its exact branch name'
      )
      expect(
        (await git(f.repoPath, 'worktree', 'list', '--porcelain')).match(/^worktree /gm)
      ).toHaveLength(2)
      expect(await git(f.repoPath, 'rev-parse', `refs/heads/${f.branch}`)).toBe(f.initialTip)
    })
  }

  it.each(['diverged', 'behind'])(
    'reuses a %s local branch without changing its tip or upstream',
    async (state) => {
      const f = await fixture()
      await git(f.repoPath, 'branch', f.branch)
      await git(f.repoPath, 'config', `branch.${f.branch}.remote`, 'origin')
      await git(f.repoPath, 'config', `branch.${f.branch}.merge`, 'refs/heads/main')
      await git(f.repoPath, 'checkout', '--quiet', f.branch)
      if (state !== 'behind') {
        await git(f.repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'local work')
      }
      const localTip = await git(f.repoPath, 'rev-parse', 'HEAD')
      await git(f.repoPath, 'checkout', '--quiet', 'main')
      await git(f.repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'remote work')
      await git(f.repoPath, 'update-ref', f.base, 'HEAD')
      const remoteTip = await git(f.repoPath, 'rev-parse', f.base)
      await mkdir(join(f.workspaceRoot, 'My-workspace'), { recursive: true })
      const picked = await f.create()
      expect(picked.checkoutExistingBranch).toBe(true)
      expect(picked.branchName).toBe(f.branch)
      expect(await git(picked.worktreePath, 'rev-parse', 'HEAD')).toBe(localTip)
      expect(await git(f.repoPath, 'rev-parse', f.base)).toBe(remoteTip)
      expect(await git(f.repoPath, 'config', `branch.${f.branch}.merge`)).toBe('refs/heads/main')
    }
  )

  it('keeps a branch reused from a second remote publishing to origin', async () => {
    const f = await fixture('upstream')
    await git(f.repoPath, 'remote', 'add', 'origin', f.repoPath)
    await git(f.repoPath, 'branch', f.branch)
    const { worktreePath, checkoutExistingBranch } = await f.create()
    expect(checkoutExistingBranch).toBe(true)
    const runGit = (args: string[]) => gitExecFileAsync(args, { cwd: worktreePath })
    expect(await resolveConfiguredGitPushTarget(runGit)).toEqual({ kind: 'first-publish' })
  })
})

describe('missing base with real Git', () => {
  const resolveBase = (
    repo: Parameters<typeof fetchMissingCreateBase>[0],
    baseBranch: string,
    fetches: RuntimeRemoteFetchController
  ) =>
    resolveRuntimeLocalWorktreeCreateBase({
      repoPath: repo.path,
      baseBranch,
      localWorktreeGitOptions: {},
      allowLocalBaseFallback: false,
      resolveRemoteTrackingBase: fetches.resolveRemoteTrackingBase.bind(fetches),
      hasRemoteTrackingRef: fetches.hasRemoteTrackingRef.bind(fetches),
      refreshRemoteTrackingBase: fetches.getOrStartRemoteTrackingBaseRefresh.bind(fetches),
      fetchMissingBase: (base, options) => fetchMissingCreateBase(repo, base, fetches, options),
      timing: createWorktreeCreateTimingRecorder()
    })

  it('takes a base from the recorded remote only when origin has no branch or tag of that name', async () => {
    const { root, repoPath } = await fixture()
    const upstream = join(root, 'upstream')
    await git(root, 'clone', '--quiet', repoPath, upstream)
    for (const tag of ['v2', 'v3', 'v4', 'v5']) {
      await git(upstream, 'tag', tag)
    }
    await git(upstream, 'branch', 'v5')
    await git(repoPath, 'branch', 'v2')
    const clone = join(root, 'clone')
    await git(root, 'clone', '--quiet', '--single-branch', '--branch', 'main', repoPath, clone)
    await git(clone, 'remote', 'add', 'upstream', upstream)
    await git(repoPath, 'checkout', '--quiet', '--detach')
    await git(repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'origin release')
    await git(repoPath, 'tag', 'v3')
    const repo = {
      path: clone,
      gitRemoteIdentity: { canonicalKey: 'acme/app', remoteName: 'upstream', remoteUrl: upstream }
    }
    const fetches = new RuntimeRemoteFetchController()
    const base = await resolveBase(repo, 'v2', fetches)
    expect(base.baseBranch).toBe('origin/v2')
    for (const originTag of ['v3', 'refs/tags/v3', 'v3^0']) {
      await fetchMissingCreateBase(repo, originTag, fetches)
    }
    await fetchMissingCreateBase(repo, 'v5', fetches)
    expect(await git(clone, 'tag', '--list')).toBe('')
    await fetchMissingCreateBase(repo, 'v4', fetches)
    expect(await git(clone, 'tag', '--list')).toBe('v4')
  })

  it.each([[[]], [['--single-branch', '--branch', 'main']]])(
    'prefers a branch over a tag of that name when the only remote is not origin (clone %j)',
    async (cloneArgs) => {
      const { root, repoPath } = await fixture()
      const clone = join(root, 'clone')
      await git(repoPath, 'branch', 'v2')
      await git(root, 'clone', '--quiet', '-o', 'upstream', ...cloneArgs, repoPath, clone)
      await git(repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'release')
      await git(repoPath, 'tag', 'v2')
      await git(repoPath, 'tag', 'only-tag')
      const repo = {
        path: clone,
        gitRemoteIdentity: { canonicalKey: 'acme/app', remoteName: 'upstream', remoteUrl: repoPath }
      }
      const fetches = new RuntimeRemoteFetchController()
      expect((await resolveBase(repo, 'v2', fetches)).baseBranch).toBe('upstream/v2')
      expect(await git(clone, 'tag', '--list')).toBe('')
      expect((await resolveBase(repo, 'only-tag', fetches)).baseBranch).toBe('only-tag')
      expect(await git(clone, 'tag', '--list')).toBe('only-tag')
    }
  )

  it('fetches a missing tag from the recorded remote when multiple remotes exclude origin', async () => {
    const { root, repoPath } = await fixture()
    const fork = join(root, 'fork')
    await git(root, 'clone', '--quiet', repoPath, fork)
    const clone = join(root, 'clone')
    await git(
      root,
      'clone',
      '--quiet',
      '-o',
      'upstream',
      '--single-branch',
      '--branch',
      'main',
      repoPath,
      clone
    )
    await git(clone, 'remote', 'add', 'fork', fork)
    await git(repoPath, 'tag', 'only-tag')
    const taggedCommit = await git(repoPath, 'rev-parse', 'refs/tags/only-tag')
    const repo = {
      path: clone,
      gitRemoteIdentity: { canonicalKey: 'acme/app', remoteName: 'upstream', remoteUrl: repoPath }
    }
    const fetches = new RuntimeRemoteFetchController()
    expect(await git(clone, 'tag', '--list')).toBe('')
    expect((await resolveBase(repo, 'only-tag', fetches)).baseBranch).toBe('only-tag')
    expect(await git(clone, 'tag', '--list')).toBe('only-tag')
    expect(await git(clone, 'rev-parse', 'refs/tags/only-tag')).toBe(taggedCommit)
  })
})

describe('saved base with real Git', () => {
  async function cloneWithReleaseBranch() {
    const { root, repoPath } = await fixture()
    await git(repoPath, 'checkout', '--quiet', '-b', 'release/1.0')
    await git(repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'release')
    const releaseTip = await git(repoPath, 'rev-parse', 'HEAD')
    await git(repoPath, 'checkout', '--quiet', 'main')
    const clone = join(root, 'clone')
    await git(root, 'clone', '--quiet', repoPath, clone)
    return { repoPath, clone, releaseTip }
  }

  const chooseReleaseBase = (clone: string) =>
    resolveLocalWorktreeCreateBase({
      repoPath: clone,
      repoWorktreeBaseRef: 'release/1.0',
      resolveDefaultBaseRef: async () => 'origin/main',
      gitOptions: {},
      probes: new RuntimeRemoteFetchController()
    })

  it('starts from the remote branch of a saved name that has no local branch', async () => {
    const { clone, releaseTip } = await cloneWithReleaseBranch()
    const chosen = await chooseReleaseBase(clone)
    expect(await git(clone, 'rev-parse', `${chosen?.baseBranch}`)).toBe(releaseTip)
  })

  it('starts from the default when the saved branch was deleted on the remote', async () => {
    const { repoPath, clone, releaseTip } = await cloneWithReleaseBranch()
    await git(repoPath, 'branch', '--quiet', '-D', 'release/1.0')
    const chosen = await chooseReleaseBase(clone)
    expect(await git(clone, 'rev-parse', 'refs/remotes/origin/release/1.0')).toBe(releaseTip)
    expect(chosen?.baseBranch).toBe('origin/main')
  })
})

describe('exact-name create with real Git', () => {
  const exact = (name: string) => ({
    name,
    branchIntent: 'create-exact' as const,
    branchNameOverride: undefined
  })
  const refused = { code: 'worktree_create_exact_name_taken' }

  // Branch prefix none, so each existing branch is the candidate's own twin after host naming.
  it.each([
    ['release..fix', 'release.fix'],
    ['Login fix', 'login-fix'],
    ['🚀 launch', 'rocket-launch'],
    // The default intent would adopt this unchecked-out branch.
    ['reusable', 'reusable']
  ])('refuses %s when branch %s exists', async (name, existing) => {
    const f = await fixture()
    await git(f.repoPath, 'branch', existing)
    await expect(f.candidate(exact(name))).rejects.toMatchObject(refused)
  })

  it('maps a branch created after the check to the refusal with no workspace left', async () => {
    const f = await fixture()
    const picked = await f.candidate(exact('late race'))
    await git(f.repoPath, 'branch', picked.branchName)
    const error = await addWorktree(
      f.repoPath,
      picked.worktreePath,
      picked.branchName,
      f.base
    ).catch((failure: unknown) => failure)
    const mapped = await exactNameLateCollision(error, {
      branchName: picked.branchName,
      worktreePath: picked.worktreePath,
      pathExists: runtimePathExists
    })
    expect(mapped).toMatchObject(refused)
    await expect(runtimePathExists(picked.worktreePath)).resolves.toBe(false)
    expect(
      (await git(f.repoPath, 'worktree', 'list', '--porcelain')).match(/^worktree /gm)
    ).toHaveLength(1)
  })
})

describe('refused worktree add with real Git', () => {
  const failedAdd = (repoPath: string, worktreePath: string, branch: string) =>
    addWorktree(repoPath, worktreePath, branch, 'main').then(
      () => expect.unreachable('the add should fail'),
      (error: unknown) => error
    )

  it('separates an add refused by an existing folder or branch from a failed own checkout', async () => {
    const f = await fixture()
    const foreign = join(f.root, 'foreign')
    await mkdir(foreign)
    await writeFile(join(foreign, 'notes.txt'), 'theirs')
    expect(isRefusedWorktreeAdd(await failedAdd(f.repoPath, foreign, 'fresh'))).toBe(true)

    await git(f.repoPath, 'branch', 'taken')
    const free = join(f.root, 'free')
    expect(isRefusedWorktreeAdd(await failedAdd(f.repoPath, free, 'taken'))).toBe(true)

    const hooks = join(f.root, 'hooks')
    await mkdir(hooks)
    await writeFile(join(hooks, 'post-checkout'), '#!/bin/sh\nexit 255\n', { mode: 0o755 })
    await git(f.repoPath, 'config', 'core.hooksPath', hooks)
    const own = join(f.root, 'own')
    expect(isRefusedWorktreeAdd(await failedAdd(f.repoPath, own, 'hooked'))).toBe(false)
    await expect(runtimePathExists(own)).resolves.toBe(true)
  })

  it.each([
    ['only fails', 'exit 1', false, 0],
    ['commits before it fails', 'git commit --quiet --allow-empty -m hook && exit 1', false, 1],
    ['sounds like a refused add of an existing branch', 'git branch main || exit 1', true, 1]
  ])('reports what is left by a hook that %s', async (_case, body, reuse, branchesLeft) => {
    const f = await fixture()
    if (reuse) {
      await git(f.repoPath, 'branch', 'hooked')
    }
    const hooks = join(f.root, 'hooks')
    await mkdir(hooks)
    await writeFile(join(hooks, 'post-checkout'), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    await git(f.repoPath, 'config', 'core.hooksPath', hooks)
    const fetches = new RuntimeRemoteFetchController()
    const left: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a create that fails in its git add reads only the settings and host setups.
    const store = {
      getSettings: () => ({
        workspaceDir: f.workspaceRoot,
        nestWorkspaces: false,
        branchPrefix: 'none'
      }),
      getProjectHostSetups: () => []
    } as unknown as RuntimeStore

    await expect(
      createRuntimeLocalManagedWorktree({
        request: {
          repoSelector: 'repo',
          name: 'hooked',
          baseBranch: 'main',
          ...(reuse ? { branchNameOverride: 'hooked', branchIntent: 'open-existing-v2' } : {}),
          onUnregisteredCheckoutLeft: () => left.push('checkout'),
          onUnregisteredBranchLeft: () => left.push('branch')
        },
        repo: { id: 'repo', path: f.repoPath, displayName: 'Repo', badgeColor: '', addedAt: 0 },
        store,
        createdWithAgent: undefined,
        resolveRemoteTrackingBase: fetches.resolveRemoteTrackingBase.bind(fetches),
        hasRemoteTrackingRef: fetches.hasRemoteTrackingRef.bind(fetches),
        getOrStartRemoteTrackingBaseRefresh:
          fetches.getOrStartRemoteTrackingBaseRefresh.bind(fetches),
        fetchMissingBase: async () => undefined,
        onWorktreeMetadataPersisted: () => expect.unreachable('the create should fail'),
        rearm: { fire: () => {} },
        timing: createWorktreeCreateTimingRecorder()
      })
    ).rejects.toThrow('Preparing worktree')

    const branches = await git(f.repoPath, 'branch', '--list', 'hooked')
    expect(branches ? 1 : 0).toBe(branchesLeft)
    await expect(runtimePathExists(join(f.workspaceRoot, 'hooked'))).resolves.toBe(reuse)
    expect(left).toEqual(branchesLeft ? ['branch'] : [])
  })

  it('enforces English ASCII for new branches, preserves Chinese display names, and still opens existing Chinese branches', async () => {
    const f = await fixture('origin', { branchPrefix: 'custom', branchPrefixCustom: '团队team' })
    // Existing unrelated ASCII branch `team/issue` must NOT be implicitly opened for `issue重复绑定`.
    await git(f.repoPath, 'branch', 'team/issue')
    const mixed = await f.candidate({
      name: 'issue重复绑定',
      branchNameOverride: undefined,
      branchIntent: undefined
    })
    expect(mixed.checkoutExistingBranch).toBe(false)
    expect(mixed.branchName).toBe('team/issue-2')
    expect(mixed.requestedDisplayName).toBe('issue重复绑定')
    expect(mixed.effectiveNameWasGenerated).toBe(false)

    // Pure Chinese falls back to an English marine creature name and preserves Chinese display name.
    const pureChinese = await f.candidate({
      name: '复用工作区名字同步',
      branchNameOverride: undefined,
      branchIntent: 'create-new'
    })
    expect(pureChinese.branchName).toMatch(/^team\/[a-z0-9-]+$/)
    expect(isGeneratedWorktreeCreateName(pureChinese.effectiveSanitizedName)).toBe(true)
    expect(pureChinese.effectiveNameWasGenerated).toBe(true)
    expect(pureChinese.requestedDisplayName).toBe('复用工作区名字同步')

    // create-exact rejects Chinese and accented non-ASCII (`café`), and keeps exact ASCII (`fix+api`) verbatim.
    await expect(
      f.candidate({
        name: '复用工作区名字同步',
        branchNameOverride: undefined,
        branchIntent: 'create-exact'
      })
    ).rejects.toMatchObject({
      name: WorktreeCreateEnglishBranchRequiredError.name,
      code: WORKTREE_CREATE_ENGLISH_BRANCH_REQUIRED_CODE
    })
    await expect(
      f.candidate({
        name: 'café',
        branchNameOverride: undefined,
        branchIntent: 'create-exact'
      })
    ).rejects.toMatchObject({
      name: WorktreeCreateEnglishBranchRequiredError.name,
      code: WORKTREE_CREATE_ENGLISH_BRANCH_REQUIRED_CODE
    })
    const exactPlus = await f.candidate({
      name: 'fix+api',
      branchNameOverride: 'fix+api',
      branchIntent: 'create-exact'
    })
    expect(exactPlus.branchName).toBe('fix+api')

    // Non-exact accented name (`café`) does not implicitly open an unrelated existing `team/cafe` branch.
    await git(f.repoPath, 'branch', 'team/cafe')
    const accentedNew = await f.candidate({
      name: 'café',
      branchNameOverride: undefined,
      branchIntent: undefined
    })
    expect(accentedNew.checkoutExistingBranch).toBe(false)
    expect(accentedNew.branchName).toBe('team/cafe-2')

    // Merely attaching linkedPR without a matching proven existing PR branch still enforces English ASCII.
    const linkedPrNew = await f.candidate({
      name: '中文新任务',
      branchNameOverride: '中文新分支',
      branchIntent: undefined,
      linkedPR: 99
    })
    expect(linkedPrNew.branchName).toMatch(/^team\/[a-z0-9-]+$/)
    expect(linkedPrNew.requestedDisplayName).toBe('中文新任务')

    // create-exact still rejects Chinese even when linkedPR + matching pushTarget are passed.
    await expect(
      f.candidate({
        name: '中文PR',
        branchNameOverride: '中文PR',
        branchIntent: 'create-exact',
        linkedPR: 99,
        pushTarget: { remoteName: 'origin', branchName: '中文PR' }
      })
    ).rejects.toMatchObject({
      name: WorktreeCreateEnglishBranchRequiredError.name,
      code: WORKTREE_CREATE_ENGLISH_BRANCH_REQUIRED_CODE
    })

    // Non-exact pure Chinese title with ASCII `fix+api` override preserves `fix+api` verbatim and marks generated creature folder for retirement.
    const chineseWithAsciiOverride = await f.candidate({
      name: '纯中文标题',
      branchNameOverride: 'fix+api',
      branchIntent: 'create-new'
    })
    expect(chineseWithAsciiOverride.branchName).toBe('fix+api')
    expect(isGeneratedWorktreeCreateName(chineseWithAsciiOverride.effectiveSanitizedName)).toBe(
      true
    )
    expect(chineseWithAsciiOverride.effectiveNameWasGenerated).toBe(true)
    expect(chineseWithAsciiOverride.requestedDisplayName).toBe('纯中文标题')

    // Pure Chinese custom prefix is omitted cleanly.
    const fChinesePrefix = await fixture('origin', {
      branchPrefix: 'custom',
      branchPrefixCustom: '中文前缀'
    })
    const noPrefix = await fChinesePrefix.candidate({
      name: 'fix-login',
      branchNameOverride: undefined,
      branchIntent: 'create-new'
    })
    expect(noPrefix.branchName).toBe('fix-login')

    // Opening an existing Chinese branch via open-existing-v2 keeps the existing branch verbatim.
    await git(f.repoPath, 'branch', '旧中文分支')
    const existingChinese = await f.candidate({
      name: '旧中文分支',
      branchNameOverride: '旧中文分支',
      branchIntent: 'open-existing-v2'
    })
    expect(existingChinese.checkoutExistingBranch).toBe(true)
    expect(existingChinese.branchName).toBe('旧中文分支')

    // Existing Chinese PR branch available locally but workspace directory collides: keeps original branch and only suffixes directory.
    const fPr = await fixture('origin', { branchPrefix: 'none' })
    await git(fPr.repoPath, 'branch', '中文-feat')
    await mkdir(join(fPr.workspaceRoot, 'feat'), { recursive: true })
    const prPathCollision = await fPr.candidate({
      name: '中文-feat',
      branchNameOverride: '中文-feat',
      branchIntent: undefined,
      linkedPR: 77,
      pushTarget: { remoteName: 'origin', branchName: '中文-feat' }
    })
    expect(prPathCollision.checkoutExistingBranch).toBe(true)
    expect(prPathCollision.branchName).toBe('中文-feat')
    expect(basename(prPathCollision.worktreePath)).toBe('feat-2')

    // Chinese PR branch busy (checked out elsewhere) + idle `feat-2` already exists at same base: skips `feat-2` and creates `feat-3`.
    await git(fPr.repoPath, 'worktree', 'add', join(fPr.workspaceRoot, 'busy-pr'), '中文-feat')
    await git(fPr.repoPath, 'branch', 'feat-2')
    const prBranchCollision = await fPr.candidate({
      name: '中文-feat',
      branchNameOverride: '中文-feat',
      branchIntent: undefined,
      linkedPR: 77,
      pushTarget: { remoteName: 'origin', branchName: '中文-feat' }
    })
    expect(prBranchCollision.checkoutExistingBranch).toBe(false)
    expect(prBranchCollision.branchName).toBe('feat-3')
    expect(basename(prBranchCollision.worktreePath)).toBe('feat-3')
  })
})

describe('derived branch namespace conflicts with real Git', () => {
  it('flattens a blocked parent slash and suffixes when the flattened branch is also taken', async () => {
    const f = await fixture('origin', { branchPrefix: 'custom', branchPrefixCustom: 'nwparker' })
    await git(f.repoPath, 'branch', 'nwparker/adhoc')
    const request = {
      name: 'adhoc/hourly build linux',
      branchNameOverride: undefined,
      branchIntent: 'create-new' as const
    }
    const first = await f.create(request)
    expect(first.worktreePath).toBe(join(f.workspaceRoot, 'adhoc-hourly-build-linux'))
    expect(await git(first.worktreePath, 'symbolic-ref', 'HEAD')).toBe(
      'refs/heads/nwparker/adhoc-hourly-build-linux'
    )
    const second = await f.create(request)
    expect(second.worktreePath).toBe(join(f.workspaceRoot, 'adhoc-hourly-build-linux-2'))
    expect(await git(second.worktreePath, 'symbolic-ref', 'HEAD')).toBe(
      'refs/heads/nwparker/adhoc-hourly-build-linux-2'
    )
  })

  it('spells the prefix like the stored ref folder only on case-insensitive repos', async () => {
    const f = await fixture('origin', { branchPrefix: 'custom', branchPrefixCustom: 'Team/Foo' })
    await git(f.repoPath, 'branch', 'team/foo/old')
    const request = { branchNameOverride: undefined, branchIntent: 'create-new' as const }
    await git(f.repoPath, 'config', 'core.ignorecase', 'false')
    expect((await f.candidate({ ...request, name: 'one' })).branchName).toBe('Team/Foo/one')
    await git(f.repoPath, 'config', 'core.ignorecase', 'true')
    const created = await f.create({ ...request, name: 'two' })
    expect(await git(created.worktreePath, 'symbolic-ref', 'HEAD')).toBe('refs/heads/team/foo/two')
    expect(await git(f.repoPath, 'for-each-ref', '--format=%(refname)', 'refs/heads/team')).toBe(
      'refs/heads/team/foo/old\nrefs/heads/team/foo/two'
    )
    // Packed refs match exact case only, so the configured spelling needs its own remote check.
    await git(f.repoPath, 'update-ref', 'refs/remotes/origin/Team/Foo/three', 'HEAD')
    await git(f.repoPath, 'pack-refs', '--all')
    expect((await f.candidate({ ...request, name: 'three' })).branchName).toBe('team/foo/three-2')
    // Git stores new refs in the folder on disk, even when packed refs use the configured spelling.
    await git(f.repoPath, 'branch', 'Team/Foo/packed')
    await git(f.repoPath, 'pack-refs', '--all')
    await git(f.repoPath, 'branch', 'TEAM/foo/loose')
    expect((await f.candidate({ ...request, name: 'four' })).branchName).toBe('TEAM/foo/four')

    // A create from the remote's own `feature/nested` keeps updating that branch.
    const own = await fixture('origin', { branchPrefix: 'custom', branchPrefixCustom: 'feature' })
    await git(own.repoPath, 'config', 'core.ignorecase', 'true')
    await git(own.repoPath, 'branch', 'Feature/old')
    const fromOwnBase = { branchNameOverride: undefined, branchIntent: undefined }
    expect((await own.candidate({ ...fromOwnBase, name: 'other' })).branchName).toBe(
      'Feature/other'
    )
    expect((await own.candidate({ ...fromOwnBase, name: 'nested' })).branchName).toBe(
      'feature/nested'
    )
  })
})
