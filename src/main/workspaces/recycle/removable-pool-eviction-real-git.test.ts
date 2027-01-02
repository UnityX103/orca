import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { addWorktree } from '../../git/worktrees/creation/worktree-add'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { getRemovableVolumeAdmissionGate } from './removable-pool-admission'
import { formatRemovablePoolLockReason, inspectRemovableWorktreeLock } from './removable-pool-lock'
import {
  generateRemovablePoolOwnerToken,
  REMOVABLE_POOL_MARKER_FILE
} from './removable-pool-marker'
import { pinRemovableRecycleCheckout } from './removable-pool-checkout-proof'
import {
  clearRemovablePoolRuntimeStateForTests,
  setRemovablePoolRuntimeState
} from './removable-pool-runtime-state'
import {
  loadExternalRecycleJournal,
  readExternalRecycleEntries,
  writeExternalRecycleEntry,
  type ExternalRecycleEntry
} from './worktree-recycle-external-journal'
import { loadRecycleJournal, writeRecycleEntry } from './worktree-recycle-journal'
import { recyclePoolStatus } from './worktree-recycle-pool-state'
import { evictRecycledWorktrees, recycleEvictionPreview } from './worktree-recycle-eviction'
import {
  deleteManagedExternalWorktree,
  evictExternalRecycledWorktrees,
  externalRecyclePoolStatus,
  parkExternalWorkspaceForRecycle
} from './removable-pool-eviction'

const createdDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  createdDirs.push(dir)
  return dir
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Orca Test',
      GIT_AUTHOR_EMAIL: 'test@orca.local',
      GIT_COMMITTER_NAME: 'Orca Test',
      GIT_COMMITTER_EMAIL: 'test@orca.local'
    }
  }).trim()
}

afterEach(() => {
  clearRemovablePoolRuntimeStateForTests()
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('removable-pool independent counting, eviction, park auto-trim & narrow managed delete (real Git)', () => {
  it('enforces independent external=5 / local=2 limits, oldest/newest sort, cross-pool preview rejection, foreign lock refusal, and managed locked delete', async () => {
    const base = makeTempDir('orca-ext-evict-')
    const profileDir = join(base, 'profile')
    const repoPath = join(base, 'repo')
    const localRoot = join(base, 'local-pool')
    const mountPath = join(base, 'ext-vol')
    const poolRoot = join(mountPath, 'pool')
    mkdirSync(profileDir, { recursive: true })
    mkdirSync(repoPath, { recursive: true })
    mkdirSync(localRoot, { recursive: true })
    mkdirSync(poolRoot, { recursive: true })

    git(repoPath, ['init', '-b', 'main'])
    writeFileSync(join(repoPath, 'index.ts'), 'export const x = 1\n')
    git(repoPath, ['add', 'index.ts'])
    git(repoPath, ['commit', '-m', 'init'])
    const baseCommit = git(repoPath, ['rev-parse', 'HEAD'])

    const ownerToken = generateRemovablePoolOwnerToken()
    const poolId = 'evictpool'
    const volumeUuid = 'FFFFFFFF-1111-2222-3333-444444444444'
    const rootStat = lstatSync(poolRoot, { bigint: true })
    const commonDir = realpathSync(join(repoPath, '.git'))
    const commonStat = lstatSync(commonDir, { bigint: true })
    writeFileSync(
      join(poolRoot, REMOVABLE_POOL_MARKER_FILE),
      JSON.stringify({
        version: 1,
        poolId,
        volumeUuid,
        repoId: 'repo-evict',
        ownerToken,
        commonDirIdentity: `${commonStat.ino.toString()}:${commonStat.birthtimeNs.toString()}`,
        commonDirPath: commonDir,
        createdAt: Date.now()
      })
    )

    const repo: Repo = {
      id: 'repo-evict',
      path: repoPath,
      displayName: 'EvictRepo',
      badgeColor: '#000',
      addedAt: Date.now(),
      worktreeRecycle: {
        enabled: true,
        idleLimit: 2,
        cleanupOrder: 'oldest',
        ruleScript: '',
        externalPool: {
          enabled: true,
          poolId,
          volumeUuid,
          mountPath,
          rootPath: poolRoot,
          rootFileId: rootStat.ino.toString(),
          rootBirthNs: rootStat.birthtimeNs.toString(),
          idleLimit: 2,
          cleanupOrder: 'oldest'
        }
      }
    }

    await Promise.all([loadRecycleJournal(profileDir), loadExternalRecycleJournal(profileDir)])
    const gate = getRemovableVolumeAdmissionGate(volumeUuid)
    const epoch = gate.openAdmission(1)
    setRemovablePoolRuntimeState({
      repoId: repo.id,
      repoPath,
      poolId,
      volumeUuid,
      mountPath,
      rootPath: poolRoot,
      state: 'online',
      mountEpoch: epoch,
      ownerToken
    })

    const scope = { repoId: repo.id, repoPath, poolId, root: poolRoot, volumeUuid }
    async function addExternalSlot(
      slotName: string,
      branch: string,
      createdAt: number,
      phase: 'idle' | 'active'
    ): Promise<ExternalRecycleEntry> {
      const wtPath = join(poolRoot, slotName)
      const lockReason = formatRemovablePoolLockReason(poolId, slotName)
      await addWorktree(repoPath, wtPath, branch, baseCommit, false, false, {
        lockReason,
        disableCowTemplate: true
      })
      if (phase === 'idle') {
        git(wtPath, ['checkout', '--detach', baseCommit])
      }
      const pinned = await pinRemovableRecycleCheckout({
        repoPath,
        rootPath: poolRoot,
        checkoutPath: wtPath,
        expectedLockReason: lockReason
      })
      const entry: ExternalRecycleEntry = {
        hostId: 'local',
        scope,
        checkout: {
          path: pinned.checkout.path,
          physicalPath: pinned.checkout.physicalPath,
          rootFileId: pinned.checkout.rootFileId,
          rootBirthNs: pinned.checkout.rootBirthNs,
          checkoutIno: pinned.checkout.stableProof.checkoutIno,
          checkoutBirthNs: pinned.checkout.stableProof.checkoutBirthNs,
          admin: pinned.checkout.admin,
          adminIno: pinned.checkout.stableProof.adminIno,
          adminBirthNs: pinned.checkout.stableProof.adminBirthNs,
          marker: pinned.checkout.stableProof.marker,
          createdAt
        },
        id: `ext-${slotName}`,
        generation: 1,
        instanceId: `inst-${slotName}`,
        branch: `refs/heads/${branch}`,
        baseCommit,
        keep: [],
        phase,
        operationId: `op-${slotName}`,
        configRevision: 1,
        lockReason,
        stableProof: pinned.checkout.stableProof
      }
      await writeExternalRecycleEntry(profileDir, entry)
      return entry
    }

    // Seed 1 local idle entry so we prove external and local pools count independently.
    await writeRecycleEntry(profileDir, {
      hostId: 'local',
      scope: { repoId: repo.id, repoPath, root: localRoot },
      checkout: {
        path: join(localRoot, 'reuse-workspace-1'),
        physicalPath: join(localRoot, 'reuse-workspace-1'),
        identity: '1:1:1',
        rootIdentity: '1:2:1',
        admin: join(repoPath, '.git', 'worktrees', 'local-1'),
        adminIdentity: '1:3:1',
        marker: 'gitdir: local',
        createdAt: 100
      },
      id: 'local-idle-1',
      generation: 1,
      instanceId: 'local-inst-1',
      branch: 'refs/heads/local-b',
      baseCommit,
      keep: [],
      phase: 'idle'
    })

    // Seed 3 external idle slots (limit=2 -> excess=1) + 1 active external slot.
    const slot1 = await addExternalSlot('reuse-workspace-1', 'b-slot-1', 1000, 'idle')
    const slot2 = await addExternalSlot('reuse-workspace-2', 'b-slot-2', 2000, 'idle')
    const slot3 = await addExternalSlot('reuse-workspace-3', 'b-slot-3', 3000, 'idle')
    const activeSlot = await addExternalSlot('reuse-workspace-4', 'b-slot-4', 4000, 'active')

    const localStatus = recyclePoolStatus(profileDir, repo)
    expect(localStatus.poolKey).toBe('local')
    expect(localStatus.directories).toHaveLength(1)
    expect(localStatus.excess).toBe(0)

    const extStatusOldest = externalRecyclePoolStatus(profileDir, repo)!
    expect(extStatusOldest.poolKey).toBe(`external:${poolId}`)
    expect(extStatusOldest.excess).toBe(1)
    expect(extStatusOldest.suggested.map((s) => s.id)).toEqual([slot1.id])

    // Verify `newest` ordering reverses suggestion stably.
    const newestRepo: Repo = {
      ...repo,
      worktreeRecycle: {
        ...repo.worktreeRecycle!,
        externalPool: { ...repo.worktreeRecycle!.externalPool!, cleanupOrder: 'newest' }
      }
    }
    expect(externalRecyclePoolStatus(profileDir, newestRepo)!.suggested.map((s) => s.id)).toEqual([
      slot3.id
    ])

    // Cross-pool preview rejection: local preview rejected by external eviction, external selection rejected by local eviction.
    await expect(
      evictExternalRecycledWorktrees({
        directory: profileDir,
        getRepo: () => repo,
        assertAvailable: () => {},
        mountEpoch: epoch,
        ownerToken,
        selected: extStatusOldest.suggested,
        preview: recycleEvictionPreview(localStatus),
        assertUnused: async () => {}
      })
    ).rejects.toThrow(/capacity changed or selection mismatched/i)

    await expect(
      evictRecycledWorktrees({
        directory: profileDir,
        getRepo: () => repo,
        assertAvailable: () => {},
        selected: extStatusOldest.suggested,
        preview: recycleEvictionPreview(extStatusOldest),
        assertUnused: async () => {}
      })
    ).rejects.toThrow(/Pool capacity changed/i)

    // Evict excess external idle slot #1 -> removes directory & registration, leaves slot2/slot3/activeSlot/local intact.
    const evicted = await evictExternalRecycledWorktrees({
      directory: profileDir,
      getRepo: () => repo,
      assertAvailable: () => {},
      mountEpoch: epoch,
      ownerToken,
      selected: extStatusOldest.suggested,
      preview: recycleEvictionPreview(extStatusOldest),
      assertUnused: async () => {}
    })
    expect(evicted.failures).toEqual([])
    expect(evicted.evictedCount).toBe(1)
    expect(existsSync(slot1.checkout.path)).toBe(false)
    expect(existsSync(slot2.checkout.path)).toBe(true)
    expect(existsSync(slot3.checkout.path)).toBe(true)
    expect(existsSync(activeSlot.checkout.path)).toBe(true)
    expect(recyclePoolStatus(profileDir, repo).directories).toHaveLength(1)

    // Parking activeSlot with autoTrimExcess=true parks slot4 (keeping its permanent lock!) and trims excess oldest (slot2).
    const parked = await parkExternalWorkspaceForRecycle({
      directory: profileDir,
      repo,
      entry: activeSlot,
      baseRef: baseCommit,
      mountEpoch: epoch,
      ownerToken,
      keep: [],
      assertUnused: async () => {},
      quiesce: async () => ({ finish: async () => {} }),
      retire: async () => {},
      autoTrimExcess: true
    })
    expect(parked.trimmedCount).toBe(1)
    expect(existsSync(slot2.checkout.path)).toBe(false)
    expect(existsSync(activeSlot.checkout.path)).toBe(true)
    expect(
      (await inspectRemovableWorktreeLock(activeSlot.checkout.admin, activeSlot.lockReason)).status
    ).toBe('owned')

    // Last-moment foreign/user lock injection must refuse managed deletion and preserve directory + lock!
    const slot5 = await addExternalSlot('reuse-workspace-5', 'b-slot-5', 5000, 'active')
    writeFileSync(join(slot5.checkout.admin, 'locked'), 'user-manual-lock\n')
    await expect(
      deleteManagedExternalWorktree({
        directory: profileDir,
        entry: slot5,
        mountEpoch: epoch,
        ownerToken,
        assertUnused: async () => {}
      })
    ).rejects.toThrow()
    expect(existsSync(slot5.checkout.path)).toBe(true)
    expect(
      (await inspectRemovableWorktreeLock(slot5.checkout.admin, slot5.lockReason)).status
    ).toBe('user-locked')

    // Dirty uncommitted edits in an idle slot must refuse eviction (never force-wipe user files).
    writeFileSync(join(slot3.checkout.path, 'unsaved-work.txt'), 'keep me\n')
    const dirtyRepo: Repo = {
      ...repo,
      worktreeRecycle: {
        ...repo.worktreeRecycle!,
        externalPool: { ...repo.worktreeRecycle!.externalPool!, idleLimit: 1 }
      }
    }
    const dirtyStatus = externalRecyclePoolStatus(profileDir, dirtyRepo)!
    expect(dirtyStatus.excess).toBe(1)
    const dirtyEvict = await evictExternalRecycledWorktrees({
      directory: profileDir,
      getRepo: () => dirtyRepo,
      assertAvailable: () => {},
      mountEpoch: epoch,
      ownerToken,
      selected: [{ poolKey: dirtyStatus.poolKey, id: slot3.id, generation: slot3.generation }],
      preview: recycleEvictionPreview(dirtyStatus),
      assertUnused: async () => {}
    })
    expect(dirtyEvict.evictedCount).toBe(0)
    expect(dirtyEvict.failures).toHaveLength(1)
    expect(existsSync(join(slot3.checkout.path, 'unsaved-work.txt'))).toBe(true)

    // Genuine online managed delete of a clean owned active slot succeeds cleanly.
    const slot6 = await addExternalSlot('reuse-workspace-6', 'b-slot-6', 6000, 'active')
    await deleteManagedExternalWorktree({
      directory: profileDir,
      entry: slot6,
      mountEpoch: epoch,
      ownerToken,
      assertUnused: async () => {}
    })
    expect(existsSync(slot6.checkout.path)).toBe(false)
    const remaining = await readWorktreeList(repoPath)
    expect(remaining.some((row) => row.path === slot6.checkout.path)).toBe(false)
    expect(readExternalRecycleEntries(profileDir).find((row) => row.id === slot6.id)?.phase).toBe(
      'evicted'
    )
  })
})
