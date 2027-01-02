import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { filterVisibleWorktrees } from '../../git/worktrees/catalog/worktree-listing'
import {
  addLockedRemovableWorktree,
  assertGitSupportsWorktreeAddLockReason,
  clearGitLockReasonCapabilityCacheForTests,
  formatRemovablePoolLockReason,
  inspectRemovableWorktreeLock,
  parseRemovablePoolLockReason
} from './removable-pool-lock'
import {
  pinRemovableRecycleCheckout,
  recycleGit,
  verifyRemovableRecycleCheckout
} from './worktree-recycle-git'
import type * as ProcessWorker from '../../worker-thread-child-process/worker-thread-child-process'

vi.mock(
  '../../worker-thread-child-process/worker-thread-child-process',
  async (importOriginal) => ({
    ...(await importOriginal<typeof ProcessWorker>()),
    canSpawnOnWorkerThread: () => false
  })
)

let fixture: string
let repoPath: string
let poolRoot: string
let baseHead: string

beforeEach(async () => {
  vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', '1')
  clearGitLockReasonCapabilityCacheForTests()
  fixture = await realpath(await mkdtemp(join(tmpdir(), 'orca-removable-lock-git-')))
  repoPath = join(fixture, 'repo')
  poolRoot = join(fixture, 'external-pool')
  await mkdir(repoPath)
  await mkdir(poolRoot)
  await recycleGit(repoPath, ['init', '-b', 'main'])
  await recycleGit(repoPath, ['config', 'user.name', 'Removable Lock Test'])
  await recycleGit(repoPath, ['config', 'user.email', 'lock@example.test'])
  await writeFile(join(repoPath, 'README.md'), 'initial\n')
  await recycleGit(repoPath, ['add', '.'])
  await recycleGit(repoPath, ['commit', '-m', 'base commit'])
  baseHead = (await recycleGit(repoPath, ['rev-parse', 'HEAD'])).stdout.trim()
})

afterEach(async () => {
  clearGitLockReasonCapabilityCacheForTests()
  vi.unstubAllEnvs()
  await rm(fixture, { recursive: true, force: true, maxRetries: 3 })
})

describe('permanent removable pool lock protocol with real Git', () => {
  it('atomically creates a permanently locked worktree, verifies exact admin/locked format, supports normal Git ops while locked, and survives git worktree prune when absent', async () => {
    const checkoutPath = join(poolRoot, 'slot-alpha')
    const expectedReason = formatRemovablePoolLockReason('pool1', 'slot-alpha')
    expect(parseRemovablePoolLockReason(expectedReason)).toEqual({
      poolId: 'pool1',
      slotId: 'slot-alpha'
    })

    const created = await addLockedRemovableWorktree({
      repoPath,
      worktreePath: checkoutPath,
      branch: 'feat/locked-work',
      startPoint: 'main',
      poolId: 'pool1',
      slotId: 'slot-alpha'
    })
    expect(created.lockReason).toBe(expectedReason)

    const pinned = await pinRemovableRecycleCheckout({
      repoPath,
      rootPath: poolRoot,
      checkoutPath,
      expectedLockReason: expectedReason
    })

    // Exact Git admin/locked bytes match expected reason + single LF.
    const rawLockBytes = await readFile(join(pinned.checkout.admin, 'locked'), 'utf8')
    expect(rawLockBytes).toBe(`${expectedReason}\n`)
    expect(await inspectRemovableWorktreeLock(pinned.checkout.admin, expectedReason)).toEqual({
      status: 'owned',
      reason: expectedReason,
      rawText: `${expectedReason}\n`
    })

    // Active locked removable worktree stays visible; idle/non-active lock reason is hidden.
    const listedBefore = await readWorktreeList(repoPath)
    expect(
      filterVisibleWorktrees(listedBefore, {}).some((wt) => wt.path === pinned.checkout.path)
    ).toBe(true)
    expect(
      filterVisibleWorktrees(listedBefore, {
        hiddenExternalLockReasons: new Set([expectedReason])
      }).some((wt) => wt.path === pinned.checkout.path)
    ).toBe(false)

    // Normal Git operations (file edits, status, commit, branch switch) work seamlessly while locked.
    await writeFile(join(checkoutPath, 'work.txt'), 'edited while locked\n')
    const status = await recycleGit(checkoutPath, ['status', '--porcelain=v1'])
    expect(status.stdout).toContain('?? work.txt')
    await recycleGit(checkoutPath, ['add', 'work.txt'])
    await recycleGit(checkoutPath, ['commit', '-m', 'work while locked'])
    await recycleGit(checkoutPath, ['checkout', '-b', 'feat/switched-while-locked'])
    expect(await inspectRemovableWorktreeLock(pinned.checkout.admin, expectedReason)).toMatchObject(
      { status: 'owned', reason: expectedReason }
    )

    // Simulate volume unplug (checkout directory disappears): `git worktree prune` MUST preserve registration!
    const parkedAside = join(fixture, 'unplugged-checkout')
    await rename(checkoutPath, parkedAside)
    await recycleGit(repoPath, ['worktree', 'prune'])
    const listedWhileOffline = await readWorktreeList(repoPath)
    const preserved = listedWhileOffline.find((wt) => wt.path === pinned.checkout.path)
    expect(preserved?.locked).toBe(true)
    expect(preserved?.lockReason).toBe(expectedReason)
    await rename(parkedAside, checkoutPath)
  })

  it('verifies bidirectional relative and absolute .git / admin gitdir backlinks independently of process cwd', async () => {
    const checkoutPath = join(poolRoot, 'slot-relative')
    const { lockReason } = await addLockedRemovableWorktree({
      repoPath,
      worktreePath: checkoutPath,
      branch: 'feat/relative-links',
      startPoint: 'main',
      poolId: 'pool2',
      slotId: 'slot-relative'
    })

    // First pin with Git's default absolute backlinks.
    const pinnedAbs = await pinRemovableRecycleCheckout({
      repoPath,
      rootPath: poolRoot,
      checkoutPath,
      expectedLockReason: lockReason
    })

    // Rewrite both `.git` and `admin/gitdir` to relative paths (resolved against checkout and admin, never cwd).
    const relAdminFromCheckout = relative(pinnedAbs.checkout.physicalPath, pinnedAbs.checkout.admin)
    const relDotGitFromAdmin = relative(
      pinnedAbs.checkout.admin,
      join(pinnedAbs.checkout.physicalPath, '.git')
    )
    await writeFile(
      join(pinnedAbs.checkout.physicalPath, '.git'),
      `gitdir: ${relAdminFromCheckout}\n`
    )
    await writeFile(join(pinnedAbs.checkout.admin, 'gitdir'), `${relDotGitFromAdmin}\n`)

    const pinnedRel = await pinRemovableRecycleCheckout({
      repoPath,
      rootPath: poolRoot,
      checkoutPath,
      expectedLockReason: lockReason
    })
    expect(pinnedRel.checkout.admin).toBe(pinnedAbs.checkout.admin)

    const verified = await verifyRemovableRecycleCheckout({
      repoPath,
      rootPath: poolRoot,
      checkoutPath,
      adminPath: pinnedRel.checkout.admin,
      volumeUuid: 'UUID-REL-1',
      expectedVolumeUuid: 'UUID-REL-1',
      ownerToken: 'owner-token-1',
      expectedOwnerToken: 'owner-token-1',
      expectedRootFileId: pinnedRel.checkout.rootFileId,
      expectedRootBirthNs: pinnedRel.checkout.rootBirthNs,
      expectedProof: pinnedRel.checkout.stableProof,
      expectedGit: { branch: 'refs/heads/feat/relative-links', allowedHeads: [baseHead] },
      mountEpoch: 3,
      previousDevSnapshot: pinnedRel.checkout.currentDev
    })
    expect(verified.devChanged).toBe(false)
    expect(verified.head).toBe(baseHead)
  })

  it('quarantines user locks, foreign removable locks, local recycle locks, and missing locks without stealing or unlocking, and rejects Git lacking --lock --reason', async () => {
    const checkoutPath = join(poolRoot, 'slot-quarantine')
    const expectedReason = formatRemovablePoolLockReason('pool3', 'slot-quarantine')
    await addLockedRemovableWorktree({
      repoPath,
      worktreePath: checkoutPath,
      detach: true,
      startPoint: 'main',
      poolId: 'pool3',
      slotId: 'slot-quarantine'
    })
    const pinned = await pinRemovableRecycleCheckout({
      repoPath,
      rootPath: poolRoot,
      checkoutPath,
      expectedLockReason: expectedReason
    })
    const lockFile = join(pinned.checkout.admin, 'locked')

    // 1. User-authored lock -> classified as user-locked, never overwritten/unlocked.
    await writeFile(lockFile, 'user manual hold\n')
    expect(await inspectRemovableWorktreeLock(pinned.checkout.admin, expectedReason)).toEqual({
      status: 'user-locked',
      reason: 'user manual hold'
    })
    await expect(
      pinRemovableRecycleCheckout({
        repoPath,
        rootPath: poolRoot,
        checkoutPath,
        expectedLockReason: expectedReason
      })
    ).rejects.toThrow(/user-locked/)
    expect(await readFile(lockFile, 'utf8')).toBe('user manual hold\n')

    // 2. Foreign removable pool lock -> isolated, never stolen.
    await writeFile(lockFile, 'orca:removable:otherPool:slot-9\n')
    expect(await inspectRemovableWorktreeLock(pinned.checkout.admin, expectedReason)).toEqual({
      status: 'foreign-removable',
      reason: 'orca:removable:otherPool:slot-9',
      parsed: { poolId: 'otherPool', slotId: 'slot-9' }
    })

    // 3. Local recycle lock -> isolated, never touched.
    await writeFile(lockFile, 'orca:recycle:abc:1\n')
    expect(await inspectRemovableWorktreeLock(pinned.checkout.admin, expectedReason)).toEqual({
      status: 'local-recycle',
      reason: 'orca:recycle:abc:1'
    })

    // 4. Missing lock -> reported missing, never auto-re-locked.
    await rm(lockFile)
    expect(await inspectRemovableWorktreeLock(pinned.checkout.admin, expectedReason)).toEqual({
      status: 'missing'
    })

    // 5. Git lacking --lock --reason capability is refused without creating an unlocked checkout.
    clearGitLockReasonCapabilityCacheForTests()
    await expect(
      assertGitSupportsWorktreeAddLockReason(repoPath, async () => ({
        stdout: 'usage: git worktree add [<options>] <path> [<commit-ish>]\n  --detach\n',
        stderr: ''
      }))
    ).rejects.toThrow(/does not support atomic/)
  })
})
