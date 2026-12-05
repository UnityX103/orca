import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { tmpdir } from 'node:os'
import type { Repo } from '../../../shared/repository/repo-types'
import { worktreeRecycleSettings } from '../../../shared/worktree/recycle/worktree-recycle-types'
import { listVisibleWorktreeGraphSharedStrict } from '../../git/worktrees/catalog/worktree-scan-cache'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { parkWorkspaceForRecycle, recyclePoolStatus } from './worktree-recycle-pool'
import { evictRecycledWorktrees, recycleEvictionPreview } from './worktree-recycle-eviction'
import { reserveRecycledCheckout } from './worktree-recycle-claim'
import { recycleGit } from './worktree-recycle-git'
import { assertRecycleInstance } from './worktree-recycle-host'
import { recoverRecycleTransactions } from './worktree-recycle-recovery'
import { resolveRecycleRule } from './worktree-recycle-rule'
import type * as ProcessWorker from '../../worker-thread-child-process/worker-thread-child-process'

vi.mock(
  '../../worker-thread-child-process/worker-thread-child-process',
  async (importOriginal) => ({
    ...(await importOriginal<typeof ProcessWorker>()),
    canSpawnOnWorkerThread: () => false
  })
)

const script =
  process.platform === 'win32'
    ? 'echo {"keep":["cache"],"clean":["Temp","*.csproj"]}'
    : `printf '%s\\n' '{"keep":["cache"],"clean":["Temp","*.csproj"]}'`
const quiesce = async () => ({ finish: async () => {} })
const authorize = async () => {}
const retire = async () => {}
let fixtureParent: string
let fixture: string
let repo: Repo
let root: string
let directory: string

beforeEach(async () => {
  vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', '1')
  fixtureParent = await realpath(tmpdir())
  fixture = await mkdtemp(join(fixtureParent, 'orca-recycle-git-'))
  root = join(fixture, 'workspaces')
  directory = join(fixture, 'profile')
  repo = {
    id: 'recycle-fixture',
    path: join(fixture, 'repo'),
    displayName: 'recycle-fixture',
    badgeColor: '',
    addedAt: 0,
    worktreeRecycle: worktreeRecycleSettings({ enabled: true, ruleScript: script })
  }
  await mkdir(repo.path)
  await mkdir(root)
  await recycleGit(repo.path, ['init', '-b', 'main'])
  await recycleGit(repo.path, ['config', 'user.name', 'Recycle fixture'])
  await recycleGit(repo.path, ['config', 'user.email', 'fixture@example.test'])
  await writeFile(join(repo.path, '.gitignore'), 'cache/\nTemp/\n*.csproj\n')
  await writeFile(join(repo.path, 'main.txt'), 'base')
  await recycleGit(repo.path, ['add', '.'])
  await recycleGit(repo.path, ['commit', '-m', 'fixture base'])
})

afterEach(async () => {
  vi.unstubAllEnvs()
  const rel = relative(fixtureParent, await realpath(fixture))
  if (!rel.startsWith('orca-recycle-git-') || isAbsolute(rel) || rel.includes('..')) {
    throw new Error('Refusing to remove a non-fixture path.')
  }
  await rm(fixture, { recursive: true, force: true, maxRetries: 3 })
})

const scope = () => ({ repoId: repo.id, repoPath: repo.path, root })

async function createFixtureCheckout(name: string): Promise<string> {
  const path = join(root, name)
  await recycleGit(repo.path, ['worktree', 'add', '-b', name, path, 'main'])
  await mkdir(join(path, 'cache'))
  await mkdir(join(path, 'Temp'))
  await writeFile(join(path, 'cache', 'original.txt'), name)
  await writeFile(join(path, 'Temp', 'scratch.txt'), 'scratch')
  await writeFile(join(path, 'generated.csproj'), 'scratch')
  return path
}

function park(path: string, instanceId: string, approvedRuleHash?: string) {
  return parkWorkspaceForRecycle({
    directory,
    scope: scope(),
    repo,
    path,
    instanceId,
    baseRef: 'main',
    authorize,
    quiesce,
    retire,
    approvedRuleHash
  })
}

function reserve(branch: string) {
  return reserveRecycledCheckout({
    directory,
    scope: scope(),
    repo,
    branch,
    baseRef: 'main',
    canClaim: () => true,
    assertUnused: authorize
  })
}

describe('durable recycle ownership with real Git worktrees', () => {
  it('parks at an already-checked-out base and gives exactly one concurrent create the same cache and a new instance', async () => {
    const checkout = await createFixtureCheckout('first-task')
    const parked = await park(checkout, 'old-instance')
    expect(parked.clean.sort()).toEqual(['Temp', 'generated.csproj'])
    expect(parked.pool.limit).toBe(2)
    expect((await readWorktreeList(repo.path)).slice(1)).toMatchObject([
      { branch: '', locked: true }
    ])
    expect(await listVisibleWorktreeGraphSharedStrict(repo.path)).toHaveLength(1)
    const [claimed, competitor] = await Promise.all([reserve('next-task'), reserve('other-task')])
    expect(competitor).toBeUndefined()
    expect(claimed?.instanceId).not.toBe('old-instance')
    expect(claimed?.path.replaceAll('\\', '/')).toBe(checkout.replaceAll('\\', '/'))
    const created = await claimed!.checkout()
    expect(created.branch).toBe('refs/heads/next-task')
    expect(await listVisibleWorktreeGraphSharedStrict(repo.path)).toHaveLength(1)
    await claimed!.publish(async () => {})
    await claimed!.finish()
    const target = `${repo.id}::${created.path}`
    const now = {
      getProfileStorageDirectory: () => directory,
      getWorktreeMeta: () => undefined,
      getWorktreeMetaForHost: () => ({ instanceId: claimed!.instanceId }),
      getRepo: () => repo,
      getRepos: () => [repo]
    }
    expect(() => assertRecycleInstance(now, target, 'local', undefined)).toThrow(
      'workspace_instance_changed'
    )
    expect(() => assertRecycleInstance(now, target, 'local', 'old-instance')).toThrow(
      'workspace_instance_changed'
    )
    expect(() => assertRecycleInstance(now, target, 'local', claimed!.instanceId)).not.toThrow()
    expect(await readFile(join(checkout, 'cache', 'original.txt'), 'utf8')).toBe('first-task')
    await expect(
      recycleGit(repo.path, ['show-ref', '--verify', 'refs/heads/first-task'])
    ).resolves.toBeDefined()
  })

  it('binds manual eviction to the preview and preserves the original branch', async () => {
    const a = await createFixtureCheckout('task-a')
    const b = await createFixtureCheckout('task-b')
    const c = await createFixtureCheckout('task-c')
    await park(a, 'a')
    await park(b, 'b')
    const { pool } = await park(c, 'c')
    expect(pool.excess).toBe(1)
    expect(pool.suggested[0].id).toBe(
      pool.directories.find((row) => row.branch === 'refs/heads/task-a')?.id
    )
    repo.worktreeRecycle = worktreeRecycleSettings({
      ...repo.worktreeRecycle,
      cleanupOrder: 'newest'
    })
    const newest = recyclePoolStatus(directory, repo)
    expect(newest.suggested[0].id).toBe(
      newest.directories.find((row) => row.branch === 'refs/heads/task-c')?.id
    )
    const chosen = newest.directories.find((row) => row.branch === 'refs/heads/task-b')!
    const request = { directory, getRepo: () => repo, selected: [chosen], assertUnused: authorize }
    await expect(
      evictRecycledWorktrees({ ...request, preview: recycleEvictionPreview(pool) })
    ).rejects.toThrow('capacity changed')
    const result = await evictRecycledWorktrees({
      ...request,
      preview: recycleEvictionPreview(newest)
    })
    expect(result.failures).toEqual([])
    expect(result.pool.directories.map((row) => row.branch).sort()).toEqual([
      'refs/heads/task-a',
      'refs/heads/task-c'
    ])
    await expect(readFile(join(b, 'cache', 'original.txt'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
    await expect(
      recycleGit(repo.path, ['show-ref', '--verify', 'refs/heads/task-b'])
    ).resolves.toBeDefined()
  })

  it('refuses a user lock and a clean rule that collides with a new tracked base file', async () => {
    const checkout = await createFixtureCheckout('protected-task')
    await recycleGit(repo.path, ['worktree', 'lock', '--reason', 'user lock', checkout])
    await expect(park(checkout, 'protected')).rejects.toThrow('unlocked')
    await recycleGit(repo.path, ['worktree', 'unlock', checkout])
    await mkdir(join(repo.path, 'Temp'))
    await writeFile(join(repo.path, 'Temp', 'tracked.txt'), 'new base')
    await recycleGit(repo.path, ['add', '-f', 'Temp/tracked.txt'])
    await recycleGit(repo.path, ['commit', '-m', 'track an ignored path'])
    await expect(park(checkout, 'protected')).rejects.toThrow('intersects a Git directory')
    expect(await readFile(join(checkout, 'Temp', 'scratch.txt'), 'utf8')).toBe('scratch')
    expect((await readWorktreeList(repo.path))[1]).toMatchObject({
      branch: 'refs/heads/protected-task'
    })
  })

  it('refuses an undeclared junction and quarantines a replaced directory before claiming it', async () => {
    const checkout = await createFixtureCheckout('replaced-task')
    const outside = join(fixture, 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'keep.txt'), 'outside')
    await symlink(
      outside,
      join(checkout, 'Temp', 'nested'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    await expect(park(checkout, 'replaced')).rejects.toThrow('filesystem boundary')
    await rm(join(checkout, 'Temp', 'nested'))
    await park(checkout, 'replaced')
    await rename(checkout, join(root, 'original'))
    await mkdir(checkout)
    await writeFile(join(checkout, 'replacement.txt'), 'replacement')
    expect(await reserve('should-not-claim')).toBeUndefined()
    expect(recyclePoolStatus(directory, repo).directories[0]).toMatchObject({ state: 'pending' })
    expect(await readFile(join(checkout, 'replacement.txt'), 'utf8')).toBe('replacement')
    expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('outside')
  })

  it('isolates shared approvals and quarantines an interrupted branch checkout', async () => {
    const checkout = await createFixtureCheckout('interrupted')
    repo.worktreeRecycle = worktreeRecycleSettings({ enabled: true })
    const scriptFile = join(repo.path, 'orca.yaml')
    await writeFile(scriptFile, `scripts:\n  recycle: |\n    ${script}\n`)
    const rule = await resolveRecycleRule(repo)
    const hash = rule?.source === 'yaml' ? rule.hash : undefined
    expect(hash).toBeDefined()
    await expect(park(checkout, 'old')).rejects.toThrow('content approval')
    await writeFile(scriptFile, `scripts:\n  recycle: |\n    ${script}\n    ${script}\n`)
    await expect(park(checkout, 'old', hash)).rejects.toThrow('content approval')
    await writeFile(scriptFile, `scripts:\n  recycle: |\n    ${script}\n`)
    await park(checkout, 'old', hash)
    const claim = await reserve('interrupted-new')
    await claim!.checkout()
    await recoverRecycleTransactions(directory)
    expect(recyclePoolStatus(directory, repo).directories[0]).toMatchObject({ state: 'pending' })
    expect(await reserve('another-task')).toBeUndefined()
    expect(await listVisibleWorktreeGraphSharedStrict(repo.path)).toHaveLength(1)
    expect(await readFile(join(checkout, 'cache', 'original.txt'), 'utf8')).toBe('interrupted')
  })
})
