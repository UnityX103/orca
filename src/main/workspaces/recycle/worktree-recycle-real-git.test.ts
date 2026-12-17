import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  mkdir,
  lstat,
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
import { captureRecycleCheckoutProof, recycleGit } from './worktree-recycle-git'
import {
  assertRecycleInstance,
  isReservedWorktreeCreatePath,
  retireActiveRecyclePath
} from './worktree-recycle-host'
import {
  closeWorktreeRecycleLogs,
  flushWorktreeRecycleLogs,
  setWorktreeRecycleLogFilePathForTests
} from './worktree-recycle-metrics'
import { recoverRecycleTransactions } from './worktree-recycle-recovery'
import {
  readRecycleEntries,
  withRecycleJournal,
  writeRecycleEntry
} from './worktree-recycle-journal'
import { resolveRecycleRule } from './worktree-recycle-rule'
import { assertHostRecyclePathUnused } from './worktree-recycle-occupancy'
import { spawnProcess } from '@orca/process-host'
import { once } from 'node:events'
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
let recycleLogPath: string

beforeEach(async () => {
  vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', '1')
  fixtureParent = await realpath(tmpdir())
  fixture = await mkdtemp(join(fixtureParent, 'orca-recycle-git-'))
  root = join(fixture, 'workspaces')
  directory = join(fixture, 'profile')
  recycleLogPath = join(fixture, 'worktree-recycle.log')
  setWorktreeRecycleLogFilePathForTests(recycleLogPath)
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
  await flushWorktreeRecycleLogs()
  closeWorktreeRecycleLogs()
  setWorktreeRecycleLogFilePathForTests(null)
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

function park(
  path: string,
  instanceId: string,
  approvedRuleHash?: string,
  orcaCreatedAt?: number,
  extra: Partial<Parameters<typeof parkWorkspaceForRecycle>[0]> = {}
) {
  return parkWorkspaceForRecycle({
    directory,
    scope: scope(),
    repo,
    path,
    instanceId,
    baseRef: 'main',
    authorize,
    assertUnused: authorize,
    quiesce,
    retire,
    approvedRuleHash,
    orcaCreatedAt,
    ...extra
  })
}

function reserve(
  branch: string,
  options: Partial<Parameters<typeof reserveRecycledCheckout>[0]> = {}
) {
  return reserveRecycledCheckout({
    directory,
    scope: scope(),
    repo,
    branch,
    baseRef: 'main',
    canClaim: () => true,
    assertUnused: authorize,
    ...options
  })
}

describe('durable recycle ownership with real Git worktrees', () => {
  it('uses explicit paths instead of the legacy script and refuses tracked or linked content before cleaning', async () => {
    const checkout = await createFixtureCheckout('declared-paths')
    const settings = worktreeRecycleSettings({
      enabled: true,
      ruleScript: 'exit 42',
      paths: { keep: ['cache'], clean: ['Temp', 'generated.csproj', 'main.txt'] }
    })
    repo.worktreeRecycle = settings
    await expect(park(checkout, 'declared-instance')).rejects.toThrow(
      'Recycle rule intersects a tracked path: main.txt'
    )
    expect(await readFile(join(checkout, 'Temp', 'scratch.txt'), 'utf8')).toBe('scratch')
    repo.worktreeRecycle = {
      ...settings,
      paths: { keep: ['cache'], clean: ['Temp', 'generated.csproj'] }
    }
    const link = join(checkout, 'cache', 'outside')
    await symlink(repo.path, link, process.platform === 'win32' ? 'junction' : 'dir')
    await expect(park(checkout, 'declared-instance')).rejects.toThrow(
      'Recycle path crosses a filesystem boundary: cache/outside'
    )
    expect(await readFile(join(checkout, 'Temp', 'scratch.txt'), 'utf8')).toBe('scratch')
    await rm(link)
    await mkdir(join(checkout, 'Assets', 'EmptyA', 'NestedEmpty'), { recursive: true })
    const parked = await park(checkout, 'declared-instance')
    const slot1 = join(root, 'reuse-workspace-1')
    expect(parked.clean.sort()).toEqual(['Temp', 'generated.csproj'])
    expect(parked.pool.directories[0].path.replaceAll('\\', '/')).toBe(slot1.replaceAll('\\', '/'))
    expect(await readFile(join(slot1, 'cache', 'original.txt'), 'utf8')).toBe('declared-paths')
    await expect(lstat(checkout)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(join(slot1, 'Assets', 'EmptyA'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })

  it('parks into a standardized English slot and gives exactly one concurrent create the same cache and a new instance', async () => {
    const checkout = await createFixtureCheckout('first-task')
    const parked = await park(checkout, 'old-instance')
    const slot1 = join(root, 'reuse-workspace-1')
    expect(parked.clean.sort()).toEqual(['Temp', 'generated.csproj'])
    expect(parked.pool.limit).toBe(2)
    expect(parked.pool.directories[0].path.replaceAll('\\', '/')).toBe(slot1.replaceAll('\\', '/'))
    expect((await readWorktreeList(repo.path)).slice(1)).toMatchObject([
      { branch: '', locked: true }
    ])
    expect(await listVisibleWorktreeGraphSharedStrict(repo.path)).toHaveLength(1)
    const [claimed, competitor] = await Promise.all([reserve('next-task'), reserve('other-task')])
    expect(competitor).toBeUndefined()
    expect(claimed?.instanceId).not.toBe('old-instance')
    expect(claimed?.path.replaceAll('\\', '/')).toBe(slot1.replaceAll('\\', '/'))
    const created = await claimed!.checkout()
    expect(created.branch).toBe('refs/heads/next-task')
    expect(await listVisibleWorktreeGraphSharedStrict(repo.path)).toHaveLength(1)
    await claimed!.publish(async () => {})
    await claimed!.finish()
    const target = `${repo.id}::${created.path}`
    const oldTarget = `${repo.id}::${checkout}`
    const now = {
      getProfileStorageDirectory: () => directory,
      getWorktreeMeta: () => undefined,
      getWorktreeMetaForHost: (id: string) =>
        id === target ? { instanceId: claimed!.instanceId } : undefined,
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
    // Old path keeps evicted instance protection after slot migration.
    expect(() => assertRecycleInstance(now, oldTarget, 'local', 'old-instance')).toThrow(
      'workspace_instance_changed'
    )
    expect(await readFile(join(slot1, 'cache', 'original.txt'), 'utf8')).toBe('first-task')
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
    const outside = join(fixture, 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'sentinel'), 'outside')
    await symlink(
      outside,
      join(chosen.path, 'cache', 'nested'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    let hostEnabled = true
    const request = {
      directory,
      getRepo: () => repo,
      selected: [chosen],
      assertUnused: authorize,
      assertAvailable: () => {
        if (!hostEnabled) {
          throw new Error('host recycling disabled')
        }
      }
    }
    await expect(
      evictRecycledWorktrees({ ...request, preview: recycleEvictionPreview(pool) })
    ).rejects.toThrow('capacity changed')
    const busy = await evictRecycledWorktrees({
      ...request,
      preview: recycleEvictionPreview(newest),
      assertUnused: async () => {
        throw new Error('fixture busy')
      }
    })
    expect(busy.failures).toMatchObject([{ reason: 'fixture busy' }])
    expect(busy.pool.directories.find((row) => row.id === chosen.id)?.state).toBe('idle')
    const disabled = await evictRecycledWorktrees({
      ...request,
      preview: recycleEvictionPreview(newest),
      assertUnused: async () => {
        hostEnabled = false
      }
    })
    expect(disabled.failures).toMatchObject([{ reason: 'host recycling disabled' }])
    expect(disabled.pool.directories.find((row) => row.id === chosen.id)?.state).toBe('idle')
    expect(await readFile(join(chosen.path, 'cache', 'original.txt'), 'utf8')).toBe('task-b')
    hostEnabled = true
    const result = await evictRecycledWorktrees({
      ...request,
      preview: recycleEvictionPreview(newest)
    })
    expect(result.failures).toEqual([])
    expect(result.pool.directories.map((row) => row.branch).sort()).toEqual([
      'refs/heads/task-a',
      'refs/heads/task-c'
    ])
    await expect(readFile(join(chosen.path, 'cache', 'original.txt'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
    await expect(
      recycleGit(repo.path, ['show-ref', '--verify', 'refs/heads/task-b'])
    ).resolves.toBeDefined()
    expect(await readFile(join(outside, 'sentinel'), 'utf8')).toBe('outside')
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
    const slot1 = join(root, 'reuse-workspace-1')
    await rename(slot1, join(root, 'original'))
    await mkdir(slot1)
    await writeFile(join(slot1, 'replacement.txt'), 'replacement')
    expect(await reserve('should-not-claim')).toBeUndefined()
    expect(recyclePoolStatus(directory, repo).directories[0]).toMatchObject({ state: 'pending' })
    expect(await readFile(join(slot1, 'replacement.txt'), 'utf8')).toBe('replacement')
    expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('outside')
  })

  it('treats a clean Git submodule as tracked and refuses dirty contents', async () => {
    const child = join(fixture, 'submodule-source')
    await mkdir(child)
    await recycleGit(child, ['init', '-b', 'main'])
    await recycleGit(child, ['config', 'user.name', 'Submodule fixture'])
    await recycleGit(child, ['config', 'user.email', 'submodule@example.test'])
    await writeFile(join(child, 'tracked.txt'), 'committed submodule data')
    await recycleGit(child, ['add', '.'])
    await recycleGit(child, ['commit', '-m', 'submodule fixture'])
    await recycleGit(repo.path, [
      '-c',
      'protocol.file.allow=always',
      'submodule',
      'add',
      child,
      'child'
    ])
    await recycleGit(repo.path, ['commit', '-m', 'tracked gitlink'])
    const checkout = await createFixtureCheckout('with-submodule')
    await recycleGit(checkout, [
      '-c',
      'protocol.file.allow=always',
      'submodule',
      'update',
      '--init'
    ])
    const file = join(checkout, 'child', 'tracked.txt')
    await writeFile(file, 'modified submodule data')
    await expect(park(checkout, 'old')).rejects.toThrow('tracked changes')
    await writeFile(file, 'committed submodule data')
    await park(checkout, 'old')
    expect(await readFile(file, 'utf8')).toBe('committed submodule data')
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
    repo.worktreeRecycleApprovedRuleHash = hash
    await writeFile(scriptFile, `scripts:\n  recycle: |\n    ${script}\n    ${script}\n`)
    await expect(park(checkout, 'old', hash)).rejects.toThrow('content approval')
    await writeFile(scriptFile, `scripts:\n  recycle: |\n    ${script}\n`)
    await park(checkout, 'old')
    const slot1 = join(root, 'reuse-workspace-1')
    const claim = await reserve('interrupted-new')
    await claim!.checkout()
    await recoverRecycleTransactions(directory)
    expect(recyclePoolStatus(directory, repo).directories[0]).toMatchObject({ state: 'pending' })
    expect(await reserve('another-task')).toBeUndefined()
    expect(await listVisibleWorktreeGraphSharedStrict(repo.path)).toHaveLength(1)
    expect(await readFile(join(slot1, 'cache', 'original.txt'), 'utf8')).toBe('interrupted')
  })

  it('leaves busy and base-incompatible checkouts idle and releases the losing path claim', async () => {
    const checkout = await createFixtureCheckout('parked')
    await park(checkout, 'original')
    const before = (await readWorktreeList(repo.path))[0].head
    await writeFile(join(repo.path, 'cache'), 'new tracked path')
    await recycleGit(repo.path, ['add', '-f', 'cache'])
    await recycleGit(repo.path, ['commit', '-m', 'incompatible base'])
    let held = false
    const options = {
      canClaim: () => (held = true),
      releasePath: () => {
        held = false
      }
    }
    expect(await reserve('incompatible', options)).toBeUndefined()
    expect(held).toBe(false)
    expect(
      await reserve('busy', {
        ...options,
        baseRef: before,
        assertUnused: async () => {
          throw new Error('fixture busy')
        }
      })
    ).toBeUndefined()
    expect(held).toBe(false)
    expect(recyclePoolStatus(directory, repo).directories[0].state).toBe('idle')
    const compatible = await reserve('compatible', { ...options, baseRef: before })
    expect(compatible?.path.replaceAll('\\', '/')).toBe(
      join(root, 'reuse-workspace-1').replaceAll('\\', '/')
    )
    await compatible?.finish()
  })

  it('recovers a publishing receipt only with the new instance, branch and checkout proof', async () => {
    const checkout = await createFixtureCheckout('old')
    await park(checkout, 'first-instance')
    const slot1 = join(root, 'reuse-workspace-1')
    const claim = (await reserve('published'))!
    await claim.checkout()
    const proof = await captureRecycleCheckoutProof(slot1)
    await expect(
      claim.publish(async () => {
        throw new Error('fixture interrupted')
      })
    ).rejects.toThrow('fixture interrupted')
    const entry = readRecycleEntries(directory).find((row) => row.phase === 'publishing')!
    expect(entry.phase).toBe('publishing')
    await recoverRecycleTransactions(directory, () => ({
      instanceId: claim.instanceId,
      recycleCheckoutProof: proof
    }))
    expect(readRecycleEntries(directory).find((row) => row.id === entry.id)?.phase).toBe('active')
    expect((await readWorktreeList(repo.path))[1]).toMatchObject({ branch: 'refs/heads/published' })
    expect((await readWorktreeList(repo.path))[1].locked).not.toBe(true)
  })

  it('recovers an interrupted preflight without changing the checkout or rotating its instance', async () => {
    const checkout = await createFixtureCheckout('original')
    await park(checkout, 'first')
    const slot1 = join(root, 'reuse-workspace-1')
    const claim = (await reserve('active'))!
    const git = await claim.checkout()
    await claim.publish(async () => {})
    const active = readRecycleEntries(directory).find((row) => row.phase === 'active')!
    await withRecycleJournal(directory, () =>
      writeRecycleEntry(directory, {
        ...active,
        phase: 'checking',
        branch: git.branch,
        instanceId: claim.instanceId,
        generation: active.generation + 1,
        checking: { head: git.head, previous: active }
      })
    )
    await recoverRecycleTransactions(directory, () => ({ instanceId: claim.instanceId }))
    expect(readRecycleEntries(directory).find((row) => row.id === active.id)).toEqual(active)
    expect(await readFile(join(slot1, 'cache', 'original.txt'), 'utf8')).toBe('original')
  })

  it('admits an existing registered checkout only if the Git marker predates its Orca creation stamp', async () => {
    const checkout = await createFixtureCheckout('existing')
    const markerStat = await lstat(join(checkout, '.git'))
    const createdAt = Math.ceil(Math.max(markerStat.birthtimeMs, markerStat.ctimeMs)) + 10_000
    await expect(
      park(checkout, 'existing-instance', undefined, createdAt - 60_000)
    ).rejects.toThrow('cannot be tied to its original Orca creation')
    const parked = await park(checkout, 'existing-instance', undefined, createdAt)
    expect(parked.clean.toSorted()).toEqual(['Temp', 'generated.csproj'])
  })

  it('keeps the path history after ordinary deletion and lets an exact new instance enter the pool', async () => {
    const checkout = await createFixtureCheckout('rebuilt')
    await park(checkout, 'first')
    const slot1 = join(root, 'reuse-workspace-1')
    const claim = (await reserve('later'))!
    await claim.checkout()
    await claim.publish(async () => {})
    await recycleGit(repo.path, ['worktree', 'remove', '--force', slot1])
    const store = {
      getProfileStorageDirectory: () => directory,
      getWorktreeMetaForHost: () => ({ instanceId: 'rebuilt' }),
      getAllWorktreeMeta: () => ({})
    }
    const id = `${repo.id}::${slot1}`
    await retireActiveRecyclePath(store, id, claim.instanceId)
    expect(isReservedWorktreeCreatePath(store, repo, slot1)).toBe(false)
    await recycleGit(repo.path, ['worktree', 'add', '-b', 'new-rebuilt', slot1, 'main'])
    expect(() => assertRecycleInstance(store, id, 'local', claim.instanceId)).toThrow(
      'workspace_instance_changed'
    )
    expect(() => assertRecycleInstance(store, id, 'local', undefined)).toThrow(
      'workspace_instance_changed'
    )
    expect(() => assertRecycleInstance(store, id, 'local', 'rebuilt')).not.toThrow()
    await expect(park(slot1, 'rebuilt')).resolves.toBeDefined()
  })

  it.skipIf(process.platform !== 'win32' && process.platform !== 'darwin')(
    'refuses a process whose command line contains no workspace path but whose cwd holds it',
    async () => {
      const checkout = await createFixtureCheckout('process')
      const processArgs = ['-e', 'process.stdout.write("ready\\n"); setInterval(() => {}, 1000)']
      const child = spawnProcess({ program: process.execPath, args: processArgs, cwd: checkout })
      const ended = once(child, 'exit')
      try {
        await once(child.stdout!, 'data')
        await expect(assertHostRecyclePathUnused(checkout)).rejects.toThrow(/still (?:holds|has)/)
      } finally {
        child.kill()
        await ended
      }
    }
  )

  it.skipIf(process.platform !== 'win32')(
    'ignores a live process mentioning a sibling directory with the same prefix',
    async () => {
      const checkout = await createFixtureCheckout('prefix')
      const sibling = `${checkout}-neighbor`
      await mkdir(sibling)
      const child = spawnProcess({
        program: process.execPath,
        args: ['-e', 'process.stdout.write("ready\\n"); setInterval(() => {}, 1000)', sibling],
        cwd: sibling
      })
      const ended = once(child, 'exit')
      try {
        await once(child.stdout!, 'data')
        await expect(assertHostRecyclePathUnused(checkout)).resolves.toBeUndefined()
      } finally {
        child.kill()
        await ended
      }
    }
  )

  it.skipIf(process.platform !== 'darwin')(
    'detects a workspace file held open by a process with an external working directory',
    async () => {
      const checkout = await createFixtureCheckout('open-file')
      const child = spawnProcess({
        program: process.execPath,
        args: [
          '-e',
          'require("node:fs").openSync(process.env.RECYCLE_FIXTURE_FILE, "r"); process.stdout.write("ready\\n"); setInterval(() => {}, 1000)'
        ],
        env: { ...process.env, RECYCLE_FIXTURE_FILE: join(checkout, 'cache', 'original.txt') },
        cwd: fixture
      })
      const ended = once(child, 'exit')
      try {
        await once(child.stdout!, 'data')
        await expect(assertHostRecyclePathUnused(checkout)).rejects.toThrow('open file')
      } finally {
        child.kill()
        await ended
      }
    }
  )
})
