import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { addWorktree } from '../../git/worktrees/creation/worktree-add'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import {
  allocateExternalFixedSlotName,
  hasDualTierRecycleConfig,
  resolveWorktreePoolPlacement
} from './worktree-pool-placement'
import { openWorktreeCreatePathClaim } from './worktree-create-in-flight'
import {
  clearRemovablePoolRuntimeStateForTests,
  setRemovablePoolRuntimeState
} from '../recycle/removable-pool-runtime-state'
import { getRemovableVolumeAdmissionGate } from '../recycle/removable-pool-admission'
import {
  formatRemovablePoolLockReason,
  inspectRemovableWorktreeLock
} from '../recycle/removable-pool-lock'
import {
  generateRemovablePoolOwnerToken,
  REMOVABLE_POOL_MARKER_FILE
} from '../recycle/removable-pool-marker'
import { pinRemovableRecycleCheckout } from '../recycle/removable-pool-checkout-proof'
import {
  loadExternalRecycleJournal,
  readExternalRecycleEntries,
  writeExternalRecycleEntry,
  type ExternalRecycleEntry
} from '../recycle/worktree-recycle-external-journal'
import {
  recordExternalCreatedWorktree,
  reserveExternalRecycledCheckout
} from '../recycle/removable-pool-claim'
import { clearRemovablePoolRecoveryStateForTests } from '../recycle/removable-pool-recovery'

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

function makeDualTierRepo(args: {
  id: string
  repoPath: string
  mountPath: string
  rootPath: string
  poolId: string
  volumeUuid: string
  rootFileId: string
  rootBirthNs: string
  externalEnabled?: boolean
}): Repo {
  return {
    id: args.id,
    path: args.repoPath,
    displayName: 'DualTierRepo',
    badgeColor: '#000',
    addedAt: Date.now(),
    worktreeRecycle: {
      enabled: true,
      idleLimit: 2,
      cleanupOrder: 'oldest',
      ruleScript: '',
      externalPool: {
        enabled: args.externalEnabled ?? true,
        poolId: args.poolId,
        volumeUuid: args.volumeUuid,
        mountPath: args.mountPath,
        rootPath: args.rootPath,
        rootFileId: args.rootFileId,
        rootBirthNs: args.rootBirthNs,
        idleLimit: 5
      }
    }
  }
}

afterEach(() => {
  clearRemovablePoolRuntimeStateForTests()
  clearRemovablePoolRecoveryStateForTests()
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('worktree-pool-placement shared placement policy', () => {
  it('routes online external APFS first with nest=false and disables prep/CoW', () => {
    const root = makeTempDir('orca-placement-')
    const repoPath = join(root, 'repo')
    const mountPath = join(root, 'vol')
    const poolRoot = join(mountPath, 'pool')
    const localRoot = join(root, 'local-workspaces')
    mkdirSync(repoPath, { recursive: true })
    mkdirSync(poolRoot, { recursive: true })
    mkdirSync(localRoot, { recursive: true })
    const stat = lstatSync(poolRoot, { bigint: true })
    const repo = makeDualTierRepo({
      id: 'repo-online',
      repoPath,
      mountPath,
      rootPath: poolRoot,
      poolId: 'ext-1',
      volumeUuid: 'AAAAAAAA-1111-2222-3333-444444444444',
      rootFileId: stat.ino.toString(),
      rootBirthNs: stat.birthtimeNs.toString()
    })
    setRemovablePoolRuntimeState({
      repoId: repo.id,
      repoPath,
      poolId: 'ext-1',
      volumeUuid: 'AAAAAAAA-1111-2222-3333-444444444444',
      mountPath,
      rootPath: poolRoot,
      state: 'online',
      mountEpoch: 3
    })

    expect(hasDualTierRecycleConfig(repo)).toBe(true)
    const placement = resolveWorktreePoolPlacement({
      repo,
      localRoot,
      localNest: true,
      hostSettings: { nativeWorktreeRecycleEnabled: true },
      platform: 'darwin'
    })
    expect(placement).toMatchObject({
      poolKey: 'external:ext-1',
      tier: 'external',
      poolId: 'ext-1',
      root: poolRoot,
      nest: false,
      epoch: 3,
      canReuse: true,
      allowPreparation: false,
      allowCowTemplate: false,
      fixedSlotNaming: true
    })

    // Exact-name requests must not silently rename the target path to reuse-workspace-N.
    const exactPlacement = resolveWorktreePoolPlacement({
      repo,
      localRoot,
      localNest: true,
      hostSettings: { nativeWorktreeRecycleEnabled: true },
      branchIntent: 'create-exact',
      platform: 'darwin'
    })
    expect(exactPlacement.tier).toBe('external')
    expect(exactPlacement.fixedSlotNaming).toBe(false)
    expect(exactPlacement.canReuse).toBe(false)

    // Ineligible shapes cannot reuse pooled slots.
    for (const extra of [
      { sparse: true },
      { checkoutExistingBranch: true },
      { hasPushTarget: true }
    ]) {
      const result = resolveWorktreePoolPlacement({
        repo,
        localRoot,
        localNest: true,
        hostSettings: { nativeWorktreeRecycleEnabled: true },
        platform: 'darwin',
        ...extra
      })
      expect(result.canReuse).toBe(false)
    }
  })

  it('falls back to resident local root when absent, but refuses silent fallback on abnormal states or requireExternal', () => {
    const root = makeTempDir('orca-placement-fallback-')
    const repoPath = join(root, 'repo')
    const mountPath = join(root, 'vol')
    const poolRoot = join(mountPath, 'pool')
    const localRoot = join(root, 'local-workspaces')
    mkdirSync(repoPath, { recursive: true })
    mkdirSync(poolRoot, { recursive: true })
    mkdirSync(localRoot, { recursive: true })
    const stat = lstatSync(poolRoot, { bigint: true })
    const repo = makeDualTierRepo({
      id: 'repo-fallback',
      repoPath,
      mountPath,
      rootPath: poolRoot,
      poolId: 'ext-2',
      volumeUuid: 'BBBBBBBB-1111-2222-3333-444444444444',
      rootFileId: stat.ino.toString(),
      rootBirthNs: stat.birthtimeNs.toString()
    })

    const absentPlacement = resolveWorktreePoolPlacement({
      repo,
      localRoot,
      localNest: true,
      hostSettings: { nativeWorktreeRecycleEnabled: true },
      volumeState: { state: 'absent', mountEpoch: 2 },
      platform: 'darwin'
    })
    expect(absentPlacement).toMatchObject({
      poolKey: 'local',
      tier: 'local',
      root: localRoot,
      nest: true,
      canReuse: true,
      allowPreparation: false,
      allowCowTemplate: false,
      fixedSlotNaming: false
    })

    // Local fallback inside the external mount must be rejected.
    expect(() =>
      resolveWorktreePoolPlacement({
        repo,
        localRoot: join(mountPath, 'nested-local'),
        localNest: true,
        hostSettings: { nativeWorktreeRecycleEnabled: true },
        volumeState: { state: 'absent', mountEpoch: 2 },
        platform: 'darwin'
      })
    ).toThrow(/cannot reside inside/i)

    // Explicit requireExternal must not fall back silently when absent.
    expect(() =>
      resolveWorktreePoolPlacement({
        repo,
        localRoot,
        localNest: true,
        hostSettings: { nativeWorktreeRecycleEnabled: true },
        requireExternal: true,
        volumeState: { state: 'absent', mountEpoch: 2 },
        platform: 'darwin'
      })
    ).toThrow(/explicitly requires external/i)

    // Abnormal states never silently switch tier.
    for (const abnormal of ['blocked', 'unknown', 'probing', 'draining', 'unmounting'] as const) {
      expect(() =>
        resolveWorktreePoolPlacement({
          repo,
          localRoot,
          localNest: true,
          hostSettings: { nativeWorktreeRecycleEnabled: true },
          volumeState: { state: abnormal, mountEpoch: 2 },
          platform: 'darwin'
        })
      ).toThrow(/refusing silent fallback/i)
    }
  })

  it('handles 1-idle concurrent claim race cleanly and expands same-tier slots beyond idleLimit=5 with atomic permanent lock', async () => {
    const base = makeTempDir('orca-ext-race-')
    const profileDir = join(base, 'profile')
    const repoPath = join(base, 'repo')
    const mountPath = join(base, 'ext-vol')
    const poolRoot = join(mountPath, 'pool')
    mkdirSync(profileDir, { recursive: true })
    mkdirSync(repoPath, { recursive: true })
    mkdirSync(poolRoot, { recursive: true })

    git(repoPath, ['init', '-b', 'main'])
    writeFileSync(join(repoPath, 'README.md'), 'hello\n')
    git(repoPath, ['add', 'README.md'])
    git(repoPath, ['commit', '-m', 'init'])
    const baseCommit = git(repoPath, ['rev-parse', 'HEAD'])

    const ownerToken = generateRemovablePoolOwnerToken()
    const poolId = 'racepool'
    const volumeUuid = 'CCCCCCCC-1111-2222-3333-444444444444'
    const rootStat = lstatSync(poolRoot, { bigint: true })
    const commonDir = realpathSync(join(repoPath, '.git'))
    const commonStat = lstatSync(commonDir, { bigint: true })
    writeFileSync(
      join(poolRoot, REMOVABLE_POOL_MARKER_FILE),
      JSON.stringify({
        version: 1,
        poolId,
        volumeUuid,
        repoId: 'repo-race',
        ownerToken,
        commonDirIdentity: `${commonStat.ino.toString()}:${commonStat.birthtimeNs.toString()}`,
        commonDirPath: commonDir,
        createdAt: Date.now()
      })
    )

    const repo = makeDualTierRepo({
      id: 'repo-race',
      repoPath,
      mountPath,
      rootPath: poolRoot,
      poolId,
      volumeUuid,
      rootFileId: rootStat.ino.toString(),
      rootBirthNs: rootStat.birthtimeNs.toString()
    })
    await loadExternalRecycleJournal(profileDir)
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

    // Seed 1 idle external slot with real atomic permanent lock.
    const slot1Path = join(poolRoot, 'reuse-workspace-1')
    const slot1Lock = formatRemovablePoolLockReason(poolId, 'reuse-workspace-1')
    await addWorktree(repoPath, slot1Path, 'seed-slot-1', baseCommit, false, false, {
      lockReason: slot1Lock,
      disableCowTemplate: true
    })
    git(slot1Path, ['checkout', '--detach', baseCommit])
    const pinned = await pinRemovableRecycleCheckout({
      repoPath,
      rootPath: poolRoot,
      checkoutPath: slot1Path,
      expectedLockReason: slot1Lock
    })
    const idleEntry: ExternalRecycleEntry = {
      hostId: 'local',
      scope: { repoId: repo.id, repoPath, poolId, root: poolRoot, volumeUuid },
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
        createdAt: pinned.checkout.createdAt
      },
      id: 'slot-entry-1',
      generation: 1,
      instanceId: 'old-inst',
      branch: 'refs/heads/seed-slot-1',
      baseCommit,
      keep: [],
      phase: 'idle',
      operationId: 'op-seed',
      configRevision: 1,
      lockReason: slot1Lock,
      stableProof: pinned.checkout.stableProof
    }
    await writeExternalRecycleEntry(profileDir, idleEntry)

    // Race 2 concurrent claimers on the single idle slot.
    const claimA = openWorktreeCreatePathClaim()
    const claimB = openWorktreeCreatePathClaim()
    try {
      const [resA, resB] = await Promise.all([
        reserveExternalRecycledCheckout({
          directory: profileDir,
          scope: idleEntry.scope,
          repo,
          branch: 'feat/race-a',
          baseRef: baseCommit,
          mountEpoch: epoch,
          ownerToken,
          canClaim: (_path, physical) => claimA.claim(physical),
          releasePath: claimA.release,
          assertUnused: async () => {}
        }),
        reserveExternalRecycledCheckout({
          directory: profileDir,
          scope: idleEntry.scope,
          repo,
          branch: 'feat/race-b',
          baseRef: baseCommit,
          mountEpoch: epoch,
          ownerToken,
          canClaim: (_path, physical) => claimB.claim(physical),
          releasePath: claimB.release,
          assertUnused: async () => {}
        })
      ])
      const winners = [resA, resB].filter((item) => item !== undefined)
      expect(winners).toHaveLength(1)
      const winner = winners[0]!
      try {
        const checkedOut = await winner.checkout()
        expect(checkedOut.path).toBe(slot1Path)
        await winner.publish(async () => {})
        // Permanent lock must remain untouched after publish!
        const lockAfterPublish = await inspectRemovableWorktreeLock(
          pinned.checkout.admin,
          slot1Lock
        )
        expect(lockAfterPublish.status).toBe('owned')
      } finally {
        await winner.finish()
      }

      // Loser expands into next free fixed slot in the same external root with atomic permanent lock.
      const expandClaim = openWorktreeCreatePathClaim()
      try {
        const allocated = allocateExternalFixedSlotName({
          rootPath: poolRoot,
          directory: profileDir,
          repoId: repo.id,
          pathClaim: expandClaim
        })
        expect(allocated.slotName).toBe('reuse-workspace-2')
        const lock2 = formatRemovablePoolLockReason(poolId, allocated.slotName)
        await addWorktree(
          repoPath,
          allocated.slotPath,
          'feat/race-expand',
          baseCommit,
          false,
          false,
          {
            lockReason: lock2,
            disableCowTemplate: true
          }
        )
        await recordExternalCreatedWorktree({
          directory: profileDir,
          scope: idleEntry.scope,
          checkoutPath: allocated.slotPath,
          branchName: 'feat/race-expand',
          slotId: allocated.slotName,
          instanceId: 'inst-expand-2',
          mountEpoch: epoch,
          configRevision: 1,
          flushMetadata: async () => {}
        })
        const listed = await readWorktreeList(repoPath)
        const expandedRow = listed.find((row) => basename(row.path) === 'reuse-workspace-2')
        expect(expandedRow?.locked).toBe(true)
        expect(expandedRow?.lockReason).toBe(lock2)
      } finally {
        expandClaim.release()
      }

      // Fill slots 3..5 to verify idleLimit=5 is a retention cap, NOT a concurrency cap -> slot 6 allocates!
      for (const idx of [3, 4, 5]) {
        mkdirSync(join(poolRoot, `reuse-workspace-${idx}`))
      }
      const sixthClaim = openWorktreeCreatePathClaim()
      try {
        const sixth = allocateExternalFixedSlotName({
          rootPath: poolRoot,
          directory: profileDir,
          repoId: repo.id,
          pathClaim: sixthClaim
        })
        expect(sixth.slotName).toBe('reuse-workspace-6')
      } finally {
        sixthClaim.release()
      }
      expect(
        readExternalRecycleEntries(profileDir).filter((r) => r.phase === 'active')
      ).toHaveLength(2)
    } finally {
      claimA.release()
      claimB.release()
    }
  })
})
