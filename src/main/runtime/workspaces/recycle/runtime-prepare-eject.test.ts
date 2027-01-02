import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { PrepareEjectError } from '../../../../shared/worktree/recycle/worktree-prepare-eject-types'
import { addWorktree } from '../../../git/worktrees/creation/worktree-add'
import { getRemovableVolumeAdmissionGate } from '../../../workspaces/recycle/removable-pool-admission'
import { formatRemovablePoolLockReason } from '../../../workspaces/recycle/removable-pool-lock'
import {
  clearRemovablePoolRuntimeStateForTests,
  getRemovablePoolRuntimeState,
  setRemovablePoolRuntimeState
} from '../../../workspaces/recycle/removable-pool-runtime-state'
import {
  loadExternalRecycleJournal,
  writeExternalRecycleEntry
} from '../../../workspaces/recycle/worktree-recycle-external-journal'
import { pinRemovableRecycleCheckout } from '../../../workspaces/recycle/removable-pool-checkout-proof'
import {
  applyPrepareEject,
  cancelPrepareEject,
  clearPrepareEjectPlansForTests,
  previewPrepareEject
} from './runtime-prepare-eject'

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
  clearPrepareEjectPlansForTests()
  clearRemovablePoolRuntimeStateForTests()
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

async function createFixture(volumeUuid: string) {
  const base = makeTempDir('orca-eject-')
  const profileDir = join(base, 'profile')
  const repoPath = join(base, 'repo')
  const mountPath = join(base, 'vol')
  const poolRoot = join(mountPath, 'pool')
  mkdirSync(profileDir, { recursive: true })
  mkdirSync(repoPath, { recursive: true })
  mkdirSync(poolRoot, { recursive: true })

  git(repoPath, ['init', '-b', 'main'])
  writeFileSync(join(repoPath, 'app.ts'), 'export const a = 1\n')
  git(repoPath, ['add', 'app.ts'])
  git(repoPath, ['commit', '-m', 'init'])
  const baseCommit = git(repoPath, ['rev-parse', 'HEAD'])

  const poolId = 'ejectpool'
  const rootStat = lstatSync(poolRoot, { bigint: true })
  const repo: Repo = {
    id: 'repo-eject',
    path: repoPath,
    displayName: 'EjectRepo',
    badgeColor: '#000',
    addedAt: 1,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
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
        idleLimit: 5
      }
    }
  }

  const wtPath = join(poolRoot, 'reuse-workspace-1')
  const lockReason = formatRemovablePoolLockReason(poolId, 'reuse-workspace-1')
  await addWorktree(repoPath, wtPath, 'feat/eject-demo', baseCommit, false, false, {
    lockReason,
    disableCowTemplate: true
  })
  const pinned = await pinRemovableRecycleCheckout({
    repoPath,
    rootPath: poolRoot,
    checkoutPath: wtPath,
    expectedLockReason: lockReason
  })
  await loadExternalRecycleJournal(profileDir)
  await writeExternalRecycleEntry(profileDir, {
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
    id: 'eject-entry-1',
    generation: 1,
    instanceId: 'inst-eject-1',
    nextInstanceId: 'inst-eject-1',
    branch: 'refs/heads/feat/eject-demo',
    baseCommit,
    keep: [],
    phase: 'active',
    operationId: 'op-eject',
    configRevision: 1,
    lockReason,
    stableProof: pinned.checkout.stableProof
  })

  const worktreeId = composeWorktreeId(repo.id, wtPath)
  const meta: WorktreeMeta = {
    displayName: 'Eject Demo',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    instanceId: 'inst-eject-1',
    pushTarget: { remoteName: 'origin', branchName: 'feat/eject-demo' },
    externalRecycleBinding: {
      poolId,
      slotId: 'reuse-workspace-1',
      stableProof: pinned.checkout.stableProof
    }
  }
  const store = {
    getRepos: () => [repo],
    getRepo: (id: string) => (id === repo.id ? repo : undefined),
    getProfileStorageDirectory: () => profileDir,
    getAllWorktreeMeta: () => ({ [worktreeId]: meta }),
    getAllWorktreeMetaForHost: () => ({ [worktreeId]: meta }),
    getWorktreeMeta: () => meta,
    getWorktreeMetaForHost: () => meta
  } as never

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
    ownerToken: 'a'.repeat(48)
  })

  return { repo, store, mountPath, poolRoot, wtPath, worktreeId, epoch, volumeUuid, poolId }
}

describe('runtime-prepare-eject orchestrator', () => {
  it('defaults clean workspaces to keep-offline, blocks caller-cwd & unsaved buffers, rejects stale tokens, and distinguishes single-volume vs whole-disk eject', async () => {
    const fx = await createFixture('11111111-2222-3333-4444-555555555555')
    const unmountSpy = vi.fn(async () => ({ ok: true as const }))
    const releaseSpy = vi.fn(async () => {})
    const restoreSpy = vi.fn(async () => {})

    const preview = await previewPrepareEject(
      {
        store: fx.store,
        platform: 'darwin',
        probeVolume: async () => ({
          deviceIdentifier: 'disk4s1',
          volumeName: 'WorkSSD',
          volumeUuid: fx.volumeUuid,
          mountPoint: fx.mountPath,
          filesystemType: 'apfs',
          filesystemName: 'APFS',
          isApfs: true,
          isInternal: false,
          isRemovableOrExternal: true,
          ejectable: true,
          writable: true
        }),
        findSiblingMountedVolumes: async () => ({
          otherMountedVolumePaths: ['/Volumes/WorkSSD-Data'],
          verified: true
        }),
        scanOccupancy: async () => ({ processes: [], unknown: false }),
        listUnsavedWindows: async () => ['EditorWindow-1']
      },
      { mode: 'preview', repoId: fx.repo.id, callerCwd: fx.wtPath }
    )

    expect(preview.callerCwdOnTargetVolume).toBe(true)
    expect(preview.volume.hasOtherMountedVolumesOnSameDisk).toBe(true)
    expect(preview.workspaces).toHaveLength(1)
    expect(preview.workspaces[0]?.defaultAction).toBe('keep-offline')

    // Calling apply while shell cwd is inside the target volume is refused safely without self-killing.
    await expect(
      applyPrepareEject(
        { store: fx.store, platform: 'darwin', unmountVolume: unmountSpy },
        {
          mode: 'apply',
          repoId: fx.repo.id,
          planId: preview.planId,
          token: preview.token,
          callerCwd: fx.wtPath,
          selections: [{ worktreeId: fx.worktreeId, action: 'keep-offline' }]
        }
      )
    ).rejects.toMatchObject({ code: 'prepare_eject_blocked' })
    expect(unmountSpy).not.toHaveBeenCalled()

    // Unsaved buffers refuse apply until explicitly confirmed.
    await expect(
      applyPrepareEject(
        {
          store: fx.store,
          platform: 'darwin',
          listUnsavedWindows: async () => ['EditorWindow-1'],
          unmountVolume: unmountSpy
        },
        {
          mode: 'apply',
          repoId: fx.repo.id,
          planId: preview.planId,
          token: preview.token,
          callerCwd: '/Users/test',
          selections: [{ worktreeId: fx.worktreeId, action: 'keep-offline' }]
        }
      )
    ).rejects.toMatchObject({ code: 'prepare_eject_blocked' })

    // Confirmed apply unmounts current volume non-force, but reports safeToUnplugWholeDisk=false due to sibling volume!
    const applied = await applyPrepareEject(
      {
        store: fx.store,
        platform: 'darwin',
        scanOccupancy: async () => ({ processes: [], unknown: false }),
        listUnsavedWindows: async () => ['EditorWindow-1'],
        releaseVolumeHandles: releaseSpy,
        restoreVolumeHandles: restoreSpy,
        unmountVolume: unmountSpy,
        findSiblingMountedVolumes: async () => ({
          otherMountedVolumePaths: ['/Volumes/WorkSSD-Data'],
          verified: true
        })
      },
      {
        mode: 'apply',
        repoId: fx.repo.id,
        planId: preview.planId,
        token: preview.token,
        callerCwd: '/Users/test',
        confirmedUnsavedBuffers: true,
        selections: [{ worktreeId: fx.worktreeId, action: 'keep-offline' }]
      }
    )
    expect(applied.volumeUnmounted).toBe(true)
    expect(applied.safeToUnplugWholeDisk).toBe(false)
    expect(applied.otherMountedVolumesOnSameDisk).toEqual(['/Volumes/WorkSSD-Data'])
    expect(applied.outcomes).toEqual([
      { worktreeId: fx.worktreeId, action: 'keep-offline', status: 'kept-offline' }
    ])
    expect(releaseSpy).toHaveBeenCalledTimes(1)
    expect(getRemovablePoolRuntimeState(fx.repo.id, fx.poolId)?.state).toBe('absent')

    // Single-use token replay is rejected as stale.
    await expect(
      applyPrepareEject(
        { store: fx.store, platform: 'darwin' },
        {
          mode: 'apply',
          repoId: fx.repo.id,
          planId: preview.planId,
          token: preview.token,
          selections: []
        }
      )
    ).rejects.toBeInstanceOf(PrepareEjectError)
  })

  it('refuses unmount on unknown occupancy or push failure (preserving commit for push-only retry) and restores subscriptions', async () => {
    const fx = await createFixture('66666666-2222-3333-4444-555555555555')
    // Stage a real file without using `git add -A`.
    writeFileSync(join(fx.wtPath, 'staged.txt'), 'ready\n')
    git(fx.wtPath, ['add', 'staged.txt'])

    const preview = await previewPrepareEject(
      {
        store: fx.store,
        platform: 'darwin',
        probeVolume: async () => null,
        findSiblingMountedVolumes: async () => ({ otherMountedVolumePaths: [], verified: true }),
        scanOccupancy: async () => ({ processes: [], unknown: false })
      },
      { mode: 'preview', repoId: fx.repo.id }
    )
    expect(preview.workspaces[0]?.stagedFiles).toEqual(['staged.txt'])
    expect(preview.workspaces[0]?.canCommitAndPush).toBe(true)

    const restoreSpy = vi.fn(async () => {})
    const unmountSpy = vi.fn(async () => ({ ok: true as const }))
    const applied = await applyPrepareEject(
      {
        store: fx.store,
        platform: 'darwin',
        scanOccupancy: async () => ({ processes: [], unknown: true }),
        pushBranch: async () => {
          throw new Error('remote unreachable')
        },
        restoreVolumeHandles: restoreSpy,
        unmountVolume: unmountSpy
      },
      {
        mode: 'apply',
        repoId: fx.repo.id,
        planId: preview.planId,
        token: preview.token,
        selections: [
          {
            worktreeId: fx.worktreeId,
            action: 'commit-and-push',
            commitMessage: 'feat: save before leaving desk'
          }
        ]
      }
    )

    expect(applied.volumeUnmounted).toBe(false)
    expect(applied.occupancyUnknown).toBe(true)
    expect(applied.restoredSubscriptions).toBe(true)
    expect(unmountSpy).not.toHaveBeenCalled()
    expect(restoreSpy).toHaveBeenCalledTimes(1)
    expect(applied.outcomes[0]).toMatchObject({
      worktreeId: fx.worktreeId,
      action: 'commit-and-push',
      status: 'committed-push-failed',
      retryPushOnly: true
    })
    // Volume state recovered back to online so work continues seamlessly.
    expect(getRemovablePoolRuntimeState(fx.repo.id, fx.poolId)?.state).toBe('online')

    // Cancel invalidates a fresh preview plan cleanly.
    const nextPreview = await previewPrepareEject(
      {
        store: fx.store,
        platform: 'darwin',
        probeVolume: async () => null,
        findSiblingMountedVolumes: async () => ({ otherMountedVolumePaths: [], verified: true }),
        scanOccupancy: async () => ({ processes: [], unknown: false })
      },
      { mode: 'preview', repoId: fx.repo.id }
    )
    const cancelled = await cancelPrepareEject(
      { restoreVolumeHandles: restoreSpy },
      { mode: 'cancel', repoId: fx.repo.id, planId: nextPreview.planId }
    )
    expect(cancelled).toEqual({
      mode: 'cancel',
      planId: nextPreview.planId,
      cancelled: true,
      restoredSubscriptions: true
    })
  })
})
