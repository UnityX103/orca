import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { tmpdir } from 'node:os'
import type { Repo } from '../../../shared/repository/repo-types'
import { worktreeRecycleSettings } from '../../../shared/worktree/recycle/worktree-recycle-types'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { parkWorkspaceForRecycle, recyclePoolStatus } from './worktree-recycle-pool'
import { reserveRecycledCheckout } from './worktree-recycle-claim'
import { captureRecycleCheckoutProof, recycleGit } from './worktree-recycle-git'
import { isReservedWorktreeCreatePath } from './worktree-recycle-host'
import { withLocalRecycleFileAction } from './worktree-recycle-action-fence'
import { createWorktreeCopiedPathsWithMetrics } from '../../ipc/worktrees/linked-paths/worktree-symlinks'
import {
  closeWorktreeRecycleLogs,
  flushWorktreeRecycleLogs,
  setWorktreeRecycleLogFilePathForTests
} from './worktree-recycle-metrics'
import {
  reconcilePendingRecycleEntry,
  recoverRecycleTransactions
} from './worktree-recycle-recovery'
import {
  readRecycleEntries,
  withRecycleJournal,
  writeRecycleEntry
} from './worktree-recycle-journal'
import { isValidSlotMoveTargetPath } from './worktree-recycle-slot'
import { normalizeIdleRecycleSlotNames } from './worktree-recycle-slot-normalize'
import {
  openWorktreeCreatePathClaim,
  resolveCreatePathAlias
} from '../creation/worktree-create-in-flight'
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
  fixture = await mkdtemp(join(fixtureParent, 'orca-recycle-slot-'))
  root = join(fixture, 'workspaces')
  directory = join(fixture, 'profile')
  recycleLogPath = join(fixture, 'worktree-recycle.log')
  setWorktreeRecycleLogFilePathForTests(recycleLogPath)
  repo = {
    id: 'recycle-slot-fixture',
    path: join(fixture, 'repo'),
    displayName: 'recycle-slot-fixture',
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
  if (!rel.startsWith('orca-recycle-slot-') || isAbsolute(rel) || rel.includes('..')) {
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

describe('recycled slot standardization, crash recovery, cross-repo fencing, and metrics logs', () => {
  it('standardizes Chinese/legacy folders on park, keeps slot on re-park, and normalizes legacy idle entries', async () => {
    const first = await createFixtureCheckout('issue重复绑定')
    const second = await createFixtureCheckout('second-legacy')
    await park(first, 'inst-1')
    await park(second, 'inst-2')
    const slot1 = join(root, 'reuse-workspace-1')
    const slot2 = join(root, 'reuse-workspace-2')
    expect(
      recyclePoolStatus(directory, repo)
        .directories.map((row) => row.path.replaceAll('\\', '/'))
        .sort()
    ).toEqual([slot1.replaceAll('\\', '/'), slot2.replaceAll('\\', '/')])

    const claim = (await reserve('english-feature'))!
    expect(claim.path.replaceAll('\\', '/')).toBe(slot1.replaceAll('\\', '/'))
    await claim.checkout()
    await claim.publish(async () => {})
    await claim.finish()
    await mkdir(join(slot1, 'Temp'), { recursive: true })
    await writeFile(join(slot1, 'Temp', 'again.txt'), 'again')
    await park(slot1, claim.instanceId)
    expect(
      recyclePoolStatus(directory, repo)
        .directories.map((row) => row.path.replaceAll('\\', '/'))
        .sort()
    ).toEqual([slot1.replaceAll('\\', '/'), slot2.replaceAll('\\', '/')])

    const legacyPath = join(root, 'legacy-parked')
    await recycleGit(repo.path, ['worktree', 'move', '-f', '-f', '--', slot2, legacyPath])
    const slot2Entry = readRecycleEntries(directory).find(
      (row) => row.phase === 'idle' && row.checkout.path.endsWith('reuse-workspace-2')
    )!
    const legacyStat = await lstat(legacyPath, { bigint: true })
    const legacyMarker = await captureRecycleCheckoutProof(legacyPath)
    await withRecycleJournal(directory, () =>
      writeRecycleEntry(directory, {
        ...slot2Entry,
        checkout: {
          ...slot2Entry.checkout,
          path: legacyPath,
          physicalPath: legacyPath,
          identity: `${legacyStat.dev}:${legacyStat.ino}:${legacyStat.birthtimeNs}`,
          marker: legacyMarker!.marker
        }
      })
    )
    const blocked = await reserve('blocked-legacy', {
      assertUnused: async (p) => {
        if (p.endsWith('legacy-parked')) {
          throw new Error('legacy busy')
        }
      }
    })
    expect(blocked?.path.replaceAll('\\', '/')).toBe(slot1.replaceAll('\\', '/'))
    await blocked?.finish()

    const normalized = await normalizeIdleRecycleSlotNames({
      directory,
      scope: scope(),
      guardsForEntry: () => ({ assertUnused: authorize })
    })
    expect(normalized.movedCount).toBe(1)
    expect(
      recyclePoolStatus(directory, repo)
        .directories.map((row) => row.path.replaceAll('\\', '/'))
        .sort()
    ).toEqual([slot1.replaceAll('\\', '/'), slot2.replaceAll('\\', '/')])
  })

  it('recovers migrating entries before move back to idle', async () => {
    const checkout = await createFixtureCheckout('migrating-before')
    await park(checkout, 'inst-m1')
    const slot1 = join(root, 'reuse-workspace-1')
    const slot2 = join(root, 'reuse-workspace-2')
    const legacyPath = join(root, 'legacy-before-move')
    await recycleGit(repo.path, ['worktree', 'move', '-f', '-f', '--', slot1, legacyPath])
    const baseEntry = readRecycleEntries(directory).find((row) => row.phase === 'idle')!
    const proofLegacy = (await captureRecycleCheckoutProof(legacyPath))!
    await withRecycleJournal(directory, () =>
      writeRecycleEntry(directory, {
        ...baseEntry,
        checkout: {
          ...baseEntry.checkout,
          path: legacyPath,
          physicalPath: legacyPath,
          identity: proofLegacy.directoryIdentity,
          marker: proofLegacy.marker
        },
        phase: 'migrating',
        slotMoveTargetPath: slot2
      })
    )
    await recoverRecycleTransactions(directory, () => undefined)
    expect(readRecycleEntries(directory).find((row) => row.id === baseEntry.id)?.phase).toBe('idle')
  })

  it('recovers migrating entries after move to slot2 and preserves old evicted tombstone', async () => {
    const checkout = await createFixtureCheckout('migrating-after')
    await park(checkout, 'inst-m2')
    const slot1 = join(root, 'reuse-workspace-1')
    const slot2 = join(root, 'reuse-workspace-2')
    const legacyPath = join(root, 'legacy-after-move')
    await recycleGit(repo.path, ['worktree', 'move', '-f', '-f', '--', slot1, legacyPath])
    const baseEntry = readRecycleEntries(directory).find((row) => row.phase === 'idle')!
    const proofLegacy = (await captureRecycleCheckoutProof(legacyPath))!
    await withRecycleJournal(directory, () =>
      writeRecycleEntry(directory, {
        ...baseEntry,
        checkout: {
          ...baseEntry.checkout,
          path: legacyPath,
          physicalPath: legacyPath,
          identity: proofLegacy.directoryIdentity,
          marker: proofLegacy.marker
        },
        phase: 'migrating',
        slotMoveTargetPath: slot2
      })
    )
    await recycleGit(repo.path, ['worktree', 'move', '-f', '-f', '--', legacyPath, slot2])
    await recoverRecycleTransactions(directory, () => undefined)
    const recovered = readRecycleEntries(directory).find((row) => row.id === baseEntry.id)!
    expect(recovered.phase).toBe('idle')
    expect(recovered.checkout.path.replaceAll('\\', '/')).toBe(slot2.replaceAll('\\', '/'))
    expect(
      readRecycleEntries(directory).some(
        (row) =>
          row.phase === 'evicted' &&
          row.checkout.path.replaceAll('\\', '/') === legacyPath.replaceAll('\\', '/')
      )
    ).toBe(true)
  })

  it('rejects replaced migrating target directories, fences both ends while pending, and reconciles once restored', async () => {
    const checkout = await createFixtureCheckout('migrating-replaced')
    await park(checkout, 'inst-m3')
    const slot1 = join(root, 'reuse-workspace-1')
    const slot3 = join(root, 'reuse-workspace-3')
    const baseEntry = readRecycleEntries(directory).find((row) => row.phase === 'idle')!
    await withRecycleJournal(directory, () =>
      writeRecycleEntry(directory, {
        ...baseEntry,
        phase: 'migrating',
        slotMoveTargetPath: slot3
      })
    )
    await recycleGit(repo.path, ['worktree', 'move', '-f', '-f', '--', slot1, slot3])
    const movedAside = join(root, 'aside-dir')
    await rename(slot3, movedAside)
    await mkdir(slot3)
    await writeFile(join(slot3, '.git'), await readFile(join(movedAside, '.git')))
    await recoverRecycleTransactions(directory, () => undefined)
    const pending = readRecycleEntries(directory).find((row) => row.id === baseEntry.id)!
    expect(pending.phase).toBe('pending')
    expect(pending.interruptedPhase).toBe('migrating')

    const guardStore = {
      getProfileStorageDirectory: () => directory,
      getWorktreeMetaForHost: () => undefined,
      getAllWorktreeMeta: () => ({})
    }
    expect(isReservedWorktreeCreatePath(guardStore, repo, slot1)).toBe(true)
    expect(isReservedWorktreeCreatePath(guardStore, repo, slot3)).toBe(true)
    await expect(
      withLocalRecycleFileAction(guardStore, [join(slot1, 'file.txt')], 'any', async () => 'ok')
    ).rejects.toThrow('workspace_instance_changed')
    await expect(
      withLocalRecycleFileAction(guardStore, [join(slot3, 'file.txt')], 'any', async () => 'ok')
    ).rejects.toThrow('workspace_instance_changed')

    await rm(slot3, { recursive: true, force: true })
    await rename(movedAside, slot3)
    await reconcilePendingRecycleEntry({
      directory,
      repoId: repo.id,
      repoPath: repo.path,
      selection: { id: pending.id, generation: pending.generation },
      readInstance: () => undefined,
      assertUnused: authorize
    })
    expect(readRecycleEntries(directory).find((row) => row.id === pending.id)?.phase).toBe('idle')
  })

  it('respects concurrent path claims on slot allocation and allows cross-repo owner after repo A eviction', async () => {
    const checkout = await createFixtureCheckout('concurrent-slot')
    const slot1 = join(root, 'reuse-workspace-1')
    const slot2 = join(root, 'reuse-workspace-2')
    const competitor = openWorktreeCreatePathClaim()
    expect(competitor.claim(await resolveCreatePathAlias(slot1))).toBe(true)
    try {
      const parked = await park(checkout, 'inst-c')
      expect(parked.pool.directories[0].path.replaceAll('\\', '/')).toBe(
        slot2.replaceAll('\\', '/')
      )
    } finally {
      competitor.release()
    }

    const repoBId = 'repo-b-fixture'
    const sharedStore = {
      getProfileStorageDirectory: () => directory,
      getWorktreeMetaForHost: (id: string) =>
        id === `${repoBId}::${checkout}` ? { instanceId: 'repo-b-inst' } : undefined,
      getAllWorktreeMeta: () => ({
        [`${repoBId}::${checkout}`]: { instanceId: 'repo-b-inst' } as never
      })
    }
    await expect(
      withLocalRecycleFileAction(
        sharedStore,
        [join(checkout, 'file.txt')],
        'repo-b-inst',
        async () => 'allowed'
      )
    ).resolves.toBe('allowed')
    await expect(
      withLocalRecycleFileAction(
        sharedStore,
        [join(checkout, 'file.txt')],
        'inst-c',
        async () => 'denied'
      )
    ).rejects.toThrow('workspace_instance_changed')
    await expect(
      withLocalRecycleFileAction(
        sharedStore,
        [join(checkout, 'file.txt')],
        undefined,
        async () => 'denied'
      )
    ).rejects.toThrow('workspace_instance_changed')

    // Enclosing ancestor workspace must NOT impersonate an evicted slot's owner.
    const ancestorStore = {
      getProfileStorageDirectory: () => directory,
      getWorktreeMetaForHost: () => undefined,
      getAllWorktreeMeta: () => ({
        [`repo-ancestor::${root}`]: { instanceId: 'inst-ancestor' } as never
      })
    }
    await expect(
      withLocalRecycleFileAction(
        ancestorStore,
        [join(checkout, 'file.txt')],
        'inst-ancestor',
        async () => 'denied'
      )
    ).rejects.toThrow('workspace_instance_changed')

    // Cross-repo active metadata at a migrating target blocks migrating recovery.
    const parkedEntry = readRecycleEntries(directory).find((row) => row.phase === 'idle')!
    const crossRepoTarget = join(root, 'reuse-workspace-3')
    await withRecycleJournal(directory, () =>
      writeRecycleEntry(directory, {
        ...parkedEntry,
        phase: 'migrating',
        slotMoveTargetPath: crossRepoTarget
      })
    )
    const crossRepoReader = Object.assign(() => undefined, {
      hasAnyLocalMeta: (candidate: string) => candidate === crossRepoTarget
    })
    await recoverRecycleTransactions(directory, crossRepoReader)
    expect(readRecycleEntries(directory).find((row) => row.id === parkedEntry.id)?.phase).toBe(
      'pending'
    )

    // Missing-instanceId co-owner at the same root is treated as ambiguous and rejected.
    const ambiguousStore = {
      getProfileStorageDirectory: () => directory,
      getWorktreeMetaForHost: () => undefined,
      getAllWorktreeMeta: () => ({
        [`${repoBId}::${checkout}`]: { instanceId: 'repo-b-inst' } as never,
        [`repo-c::${checkout}`]: {} as never
      })
    }
    await expect(
      withLocalRecycleFileAction(
        ambiguousStore,
        [join(checkout, 'file.txt')],
        'repo-b-inst',
        async () => 'denied'
      )
    ).rejects.toThrow('workspace_instance_changed')

    // Symlinked workspace root accepts physical-root slot targets.
    expect(
      isValidSlotMoveTargetPath(
        { repoId: repo.id, repoPath: repo.path, root: '/symlink/workspaces' },
        '/real/workspaces/old-task',
        '/real/workspaces/reuse-workspace-1',
        '/real/workspaces'
      )
    ).toBe(true)
  })

  it('aborts cleaning with zero deletions if directory becomes occupied after cleanedBytes sizing', async () => {
    const checkout = await createFixtureCheckout('busy-after-size')
    await expect(
      park(checkout, 'inst-busy', {
        assertUnused: async () => {
          throw new Error('occupied after sizing')
        }
      })
    ).rejects.toThrow('occupied after sizing')
    expect(await readFile(join(checkout, 'Temp', 'scratch.txt'), 'utf8')).toBe('scratch')
    expect(await readFile(join(checkout, 'generated.csproj'), 'utf8')).toBe('scratch')
  })

  it('writes NDJSON park and reuse space metrics (same-commit, diff-commit, legacy backfill, and budget-exhausted unknown)', async () => {
    const checkout = await createFixtureCheckout('metrics-task')
    const originalHead = (await readWorktreeList(repo.path))[1].head
    await park(checkout, 'inst-metrics')
    const slot1 = join(root, 'reuse-workspace-1')

    const sameClaim = (await reserve('same-commit-branch'))!
    await sameClaim.checkout()
    await sameClaim.publish(async () => {})
    sameClaim.recordReuseLog({
      clonedBytes: 100,
      clonedCount: 1,
      copiedBytes: 50,
      copiedCount: 2,
      fallbackCopiedBytes: 20,
      fallbackCopiedCount: 1,
      skippedCount: 1,
      failedCount: 0
    })
    await sameClaim.finish()

    await park(slot1, sameClaim.instanceId)
    await writeFile(join(repo.path, 'main.txt'), 'base-updated-content-1234567890')
    await writeFile(join(repo.path, 'added.txt'), 'added-file-payload')
    await recycleGit(repo.path, ['add', '.'])
    await recycleGit(repo.path, ['commit', '-m', 'advance main for diff rewrite test'])

    const idleEntry = readRecycleEntries(directory).find((row) => row.phase === 'idle')!
    await withRecycleJournal(directory, () =>
      writeRecycleEntry(directory, { ...idleEntry, metrics: undefined })
    )
    const diffClaim = (await reserve('diff-commit-branch'))!
    await diffClaim.checkout()
    await diffClaim.publish(async () => {})
    diffClaim.recordReuseLog({
      clonedBytes: 0,
      clonedCount: 0,
      copiedBytes: 25,
      copiedCount: 1,
      fallbackCopiedBytes: 0,
      fallbackCopiedCount: 0,
      skippedCount: 0,
      failedCount: 0
    })
    await diffClaim.finish()

    await park(slot1, diffClaim.instanceId, { metricsBudgetOptions: { maxEntries: 1 } })

    await flushWorktreeRecycleLogs()
    const lines = (await readFile(recycleLogPath, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    const parkLogs = lines.filter((row) => row.event === 'park')
    const reuseLogs = lines.filter((row) => row.event === 'reuse')
    expect(parkLogs.length).toBeGreaterThanOrEqual(3)
    expect(reuseLogs).toHaveLength(2)

    const firstPark = parkLogs[0]
    expect(firstPark).toMatchObject({
      event: 'park',
      renamed: true,
      slotName: 'reuse-workspace-1',
      oldBranch: 'refs/heads/metrics-task',
      oldCommit: originalHead,
      metricsComplete: true
    })
    expect(typeof firstPark.cleanedBytes).toBe('number')
    expect(firstPark.cleanedBytes).toBeGreaterThan(0)
    expect(typeof firstPark.keptBytes).toBe('number')
    expect(firstPark.keptBytes).toBeGreaterThan(0)
    expect(typeof firstPark.trackedBytes).toBe('number')
    expect(firstPark.parkedTotalBytes).toBe(
      (firstPark.keptBytes as number) + (firstPark.trackedBytes as number)
    )
    expect(firstPark.estimatedFutureReuseSavedBytes).toBe(firstPark.parkedTotalBytes)
    expect(typeof firstPark.durationMs).toBe('number')

    const sameReuse = reuseLogs[0]
    expect(sameReuse).toMatchObject({
      event: 'reuse',
      slotName: 'reuse-workspace-1',
      newBranch: 'refs/heads/same-commit-branch',
      gitCheckoutRewrittenBytes: 0,
      gitCheckoutRewrittenFiles: 0,
      gitCheckoutDeletedFiles: 0,
      gitCheckoutRewrittenEstimated: true,
      includeCopiedBytes: 50,
      includeClonedBytes: 100,
      includeFallbackCopiedBytes: 20,
      includeSkippedCount: 1,
      includeFailedCount: 0,
      totalRewrittenBytes: 50,
      metricsComplete: true
    })
    expect(sameReuse.savedBytes).toBe(sameReuse.parkedTotalBytes)

    const diffReuse = reuseLogs[1]
    expect(diffReuse).toMatchObject({
      event: 'reuse',
      slotName: 'reuse-workspace-1',
      newBranch: 'refs/heads/diff-commit-branch',
      gitCheckoutRewrittenFiles: 2,
      gitCheckoutDeletedFiles: 0,
      gitCheckoutRewrittenEstimated: true,
      includeCopiedBytes: 25,
      metricsComplete: true
    })
    expect(diffReuse.gitCheckoutRewrittenBytes).toBe(
      Buffer.byteLength('base-updated-content-1234567890') + Buffer.byteLength('added-file-payload')
    )
    expect(diffReuse.totalRewrittenBytes).toBe((diffReuse.gitCheckoutRewrittenBytes as number) + 25)
    expect(diffReuse.savedBytes).toBe(
      Math.max(
        0,
        (diffReuse.parkedTotalBytes as number) - (diffReuse.gitCheckoutRewrittenBytes as number)
      )
    )

    const budgetExhaustedPark = parkLogs.at(-1)!
    expect(budgetExhaustedPark.metricsComplete).toBe(false)
    expect(budgetExhaustedPark.parkedTotalBytes).toBeUndefined()
    // Optional post-move metrics exhaustion never quarantines an already-valid idle slot.
    expect(readRecycleEntries(directory).find((row) => row.phase === 'idle')).toBeDefined()

    // Real .worktreeinclude copy -> recordReuseLog records exact copied bytes.
    await writeFile(join(repo.path, '.env.local'), 'SECRET_TOKEN=123456')
    const realCopyClaim = (await reserve('real-copy-branch'))!
    await realCopyClaim.checkout()
    await realCopyClaim.publish(async () => {})
    const copied = await createWorktreeCopiedPathsWithMetrics(
      repo.path,
      realCopyClaim.path,
      ['.env.local'],
      { platform: 'linux' }
    )
    realCopyClaim.recordReuseLog(copied.metrics)
    await realCopyClaim.finish()
    expect(await readFile(join(realCopyClaim.path, '.env.local'), 'utf8')).toBe(
      'SECRET_TOKEN=123456'
    )
    await rm(join(realCopyClaim.path, '.env.local'), { force: true })

    // Interrupted post-publish include copy (finish() without recordReuseLog) marks unknown, not 0/complete.
    await park(slot1, realCopyClaim.instanceId)
    const incompleteClaim = (await reserve('interrupted-include-branch'))!
    await incompleteClaim.checkout()
    await incompleteClaim.publish(async () => {})
    await incompleteClaim.finish()

    await flushWorktreeRecycleLogs()
    const allReuseLogs = (await readFile(recycleLogPath, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((row) => row.event === 'reuse')
    const realCopyLog = allReuseLogs.find((row) => row.newBranch === 'refs/heads/real-copy-branch')!
    expect(realCopyLog.includeCopiedBytes).toBe(Buffer.byteLength('SECRET_TOKEN=123456'))
    expect(realCopyLog.totalRewrittenBytes).toBe(Buffer.byteLength('SECRET_TOKEN=123456'))
    expect(realCopyLog.metricsComplete).toBe(true)

    const incompleteLog = allReuseLogs.find(
      (row) => row.newBranch === 'refs/heads/interrupted-include-branch'
    )!
    expect(incompleteLog.metricsComplete).toBe(false)
    expect(incompleteLog.metricsReason).toBe('include-copy-incomplete')
    expect(incompleteLog.includeCopiedBytes).toBeUndefined()
    expect(incompleteLog.totalRewrittenBytes).toBeUndefined()
  })
})
