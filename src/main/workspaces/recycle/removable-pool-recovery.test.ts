import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { composeWorktreeId } from '../../../shared/worktree/id'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { addWorktree } from '../../git/worktrees/creation/worktree-add'
import { isReleasableDiedAddLock } from '../removal/died-worktree-add-lock'
import { isWorkspaceCleanupLockedByGit } from '../cleanup/scan/workspace-cleanup-git-lock'
import { pruneMetadataMissingFromAuthoritativeLocalScan } from '../catalog/authoritative-local-worktree-metadata-pruning'
import { pruneLineageForMissingRepoWorktrees } from '../catalog/worktree-lineage-pruning'
import { isLocalWorktreeProvenRemoved } from '../../runtime/workspaces/removal/removed-local-worktree-proof'
import {
  scanRepoWorktreeRows,
  stampRepoWorktreeRows
} from '../../runtime/workspaces/catalog/repo-worktree-row-resolution'
import { getLocalWorktreeScanGeneration } from '../catalog/local-worktree-scan-generation'
import {
  assertWorkspaceNotOfflineExternal,
  clearRemovablePoolRuntimeStateForTests,
  getOfflineExternalWorkspaceBlocker,
  OfflineExternalWorkspaceError,
  setRemovablePoolRuntimeState
} from './removable-pool-runtime-state'
import { getRemovableVolumeAdmissionGate } from './removable-pool-admission'
import { formatRemovablePoolLockReason } from './removable-pool-lock'
import {
  generateRemovablePoolOwnerToken,
  REMOVABLE_POOL_MARKER_FILE
} from './removable-pool-marker'
import { pinRemovableRecycleCheckout } from './removable-pool-checkout-proof'
import {
  loadExternalRecycleJournal,
  readExternalRecycleEntries,
  writeExternalRecycleEntry,
  type ExternalRecycleEntry
} from './worktree-recycle-external-journal'
import {
  clearRemovablePoolRecoveryStateForTests,
  recoverRemovablePoolTransactions
} from './removable-pool-recovery'
import { isReservedWorktreeCreatePath, retireActiveRecyclePath } from './worktree-recycle-host'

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
  clearRemovablePoolRecoveryStateForTests()
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('removable-pool offline protection & remount single-flight recovery', () => {
  it('protects offline/unknown external workspaces across pruning, lineage, cleanup lock, removal proof, and PTY/agent access without disk I/O', async () => {
    const base = makeTempDir('orca-offline-guard-')
    const profileDir = join(base, 'profile')
    const repoPath = join(base, 'repo')
    const offlineMount = join(base, 'unmounted-vol')
    const offlineRoot = join(offlineMount, 'pool')
    const offlineWt = join(offlineRoot, 'reuse-workspace-1')
    mkdirSync(profileDir, { recursive: true })
    mkdirSync(repoPath, { recursive: true })
    await loadExternalRecycleJournal(profileDir)

    const poolId = 'offpool'
    const volumeUuid = 'DDDDDDDD-1111-2222-3333-444444444444'
    const repo: Repo = {
      id: 'repo-off',
      path: repoPath,
      displayName: 'OfflineRepo',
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
          mountPath: offlineMount,
          rootPath: offlineRoot,
          rootFileId: '999',
          rootBirthNs: '1000',
          idleLimit: 5
        }
      }
    }
    const worktreeId = composeWorktreeId(repo.id, offlineWt)

    // Startup default state is unknown -> immediately protected!
    const blocker = getOfflineExternalWorkspaceBlocker({ repo, worktreeId, path: offlineWt })
    expect(blocker?.blocked).toBe(true)
    expect(blocker?.storageState).toBe('unknown')

    // PTY/agent server-side interception refuses offline external workspace.
    expect(() => assertWorkspaceNotOfflineExternal({ repo, worktreeId, path: offlineWt })).toThrow(
      OfflineExternalWorkspaceError
    )

    // Died-add lock and cleanup git-lock never unlock or probe an offline removable worktree.
    const lockReason = formatRemovablePoolLockReason(poolId, 'reuse-workspace-1')
    expect(
      await isReleasableDiedAddLock({ locked: true, lockReason, path: offlineWt }, repoPath, {})
    ).toBe(false)
    expect(
      await isWorkspaceCleanupLockedByGit(
        { locked: true, lockReason, path: offlineWt },
        { repo, localGitOptions: {} }
      )
    ).toBe(true)

    // Authoritative metadata pruning must NOT probe or delete offline external metadata!
    const probeSpy = vi.fn(async () => new Map<string, boolean>())
    const pruneSpy = vi.fn(() => [])
    const pruneRes = await pruneMetadataMissingFromAuthoritativeLocalScan({
      store: {
        getRepos: () => [repo],
        pruneSessionlessMissingLocalWorktreeMetadataForRepo: pruneSpy,
        getProfileStorageDirectory: () => profileDir
      },
      repo,
      gitWorktrees: [
        {
          path: repoPath,
          head: 'a'.repeat(40),
          branch: 'refs/heads/main',
          isBare: false,
          isMainWorktree: true
        }
      ],
      scan: {
        repo: { id: repo.id, path: repo.path },
        metadata: [{ worktreeId, revision: 1 }]
      } as never,
      scanGeneration: getLocalWorktreeScanGeneration(repo.id),
      pathsExistOrAreUnverifiable: probeSpy
    })
    expect(probeSpy).not.toHaveBeenCalled()
    expect(pruneSpy).not.toHaveBeenCalled()
    expect(pruneRes.removedWorktreeIds).toEqual([])
    expect(pruneRes.preservedMetadataCandidateIds.has(worktreeId)).toBe(true)

    // Lineage pruning must preserve offline external worktree lineage.
    const removeLineageSpy = vi.fn()
    pruneLineageForMissingRepoWorktrees(
      {
        getRepos: () => [repo],
        getWorktreeMeta: () =>
          ({
            externalRecycleBinding: {
              poolId,
              slotId: 'reuse-workspace-1',
              stableProof: {
                checkoutIno: '1',
                checkoutBirthNs: '1',
                adminIno: '2',
                adminBirthNs: '2',
                marker: 'm',
                lockReason
              }
            }
          }) as WorktreeMeta,
        setWorktreeMeta: vi.fn(),
        getAllWorktreeLineage: () => ({
          [worktreeId]: {
            worktreeId,
            worktreeInstanceId: 'inst-off-1',
            parentWorktreeId: composeWorktreeId(repo.id, repoPath),
            parentWorktreeInstanceId: 'p1',
            origin: 'manual' as const,
            capture: { confidence: 'explicit' as const, source: 'manual-action' as const },
            createdAt: 1
          }
        }),
        removeWorktreeLineage: removeLineageSpy
      },
      repo,
      [
        {
          path: repoPath,
          head: 'a'.repeat(40),
          branch: 'refs/heads/main',
          isBare: false,
          isMainWorktree: true
        }
      ]
    )
    expect(removeLineageSpy).not.toHaveBeenCalled()

    // Removal proof must return false (offline drive is NOT proven removed).
    const provenRemoved = await isLocalWorktreeProvenRemoved(
      {
        getRepos: () => [repo],
        getRepo: () => repo,
        getProjects: () => [],
        getSettings: () => ({}) as never,
        getAllWorktreeMeta: () => ({}),
        getAllWorktreeMetaForHost: () => ({})
      },
      worktreeId
    )
    expect(provenRemoved).toBe(false)

    // retireActiveRecyclePath must never advance an offline external checkout to evicted on ENOENT.
    await writeExternalRecycleEntry(profileDir, {
      hostId: 'local',
      scope: { repoId: repo.id, repoPath, poolId, root: offlineRoot, volumeUuid },
      checkout: {
        path: offlineWt,
        physicalPath: offlineWt,
        rootFileId: '999',
        rootBirthNs: '1000',
        checkoutIno: '100',
        checkoutBirthNs: '1000',
        admin: join(repoPath, '.git', 'worktrees', 'reuse-workspace-1'),
        adminIno: '101',
        adminBirthNs: '1000',
        marker: 'gitdir: ...',
        createdAt: 1
      },
      id: 'ext-offline-active',
      generation: 1,
      instanceId: 'inst-off-1',
      nextInstanceId: 'inst-off-1',
      branch: 'refs/heads/feat/off',
      baseCommit: 'a'.repeat(40),
      keep: [],
      phase: 'active',
      operationId: 'op-off',
      configRevision: 1,
      lockReason,
      stableProof: {
        checkoutIno: '100',
        checkoutBirthNs: '1000',
        adminIno: '101',
        adminBirthNs: '1000',
        marker: 'gitdir: ...',
        lockReason
      }
    })
    await retireActiveRecyclePath(
      { getProfileStorageDirectory: () => profileDir },
      worktreeId,
      'inst-off-1'
    )
    expect(readExternalRecycleEntries(profileDir)[0]?.phase).toBe('active')

    // Catalog projection preserves offline external active workspace as read-only placeholder and never mints a new instanceId!
    setRemovablePoolRuntimeState({
      repoId: repo.id,
      repoPath,
      poolId,
      volumeUuid,
      mountPath: offlineMount,
      rootPath: offlineRoot,
      state: 'absent',
      mountEpoch: 2
    })
    const offlineMeta = {
      displayName: 'off',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0,
      externalRecycleBinding: {
        poolId,
        slotId: 'reuse-workspace-1',
        stableProof: {
          checkoutIno: '100',
          checkoutBirthNs: '1000',
          adminIno: '101',
          adminBirthNs: '1000',
          marker: 'gitdir: ...',
          lockReason
        },
        lastKnownBranch: 'refs/heads/feat/off',
        lastKnownHead: 'a'.repeat(40)
      }
    } as WorktreeMeta
    const setMetaSpy = vi.fn(() => offlineMeta)
    const catalogStore = {
      getRepos: () => [repo],
      getRepo: () => repo,
      getProjects: () => [],
      getSettings: () => ({}) as never,
      getAllWorktreeMeta: () => ({ [worktreeId]: offlineMeta }),
      getAllWorktreeMetaForHost: () => ({ [worktreeId]: offlineMeta }),
      getWorktreeMeta: () => offlineMeta,
      getWorktreeMetaForHost: () => offlineMeta,
      setWorktreeMeta: setMetaSpy,
      getAllWorktreeLineage: () => ({}),
      getAllWorkspaceLineage: () => ({}),
      removeWorktreeLineage: vi.fn(),
      adoptWorktreeIdentity: vi.fn()
    }
    const scanned = await scanRepoWorktreeRows(
      {
        store: catalogStore,
        scanRepo: async () => ({
          ok: true,
          worktrees: [
            {
              path: repoPath,
              head: 'a'.repeat(40),
              branch: 'refs/heads/main',
              isBare: false,
              isMainWorktree: true
            }
          ]
        })
      },
      repo,
      new Map()
    )
    const placeholder = scanned.worktrees.find((row) => row.path === offlineWt)
    expect(placeholder).toBeDefined()
    expect(placeholder?.storageState).toBe('offline')
    expect(placeholder?.branch).toBe('refs/heads/feat/off')
    stampRepoWorktreeRows({ store: catalogStore }, repo, scanned, { [worktreeId]: offlineMeta }, 1)
    expect(setMetaSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: worktreeId }),
      expect.anything()
    )
  })

  it('recovers provable phases single-flight per pool+epoch, skips active leases, and quarantines unsafe phases to pending', async () => {
    const base = makeTempDir('orca-ext-recover-')
    const profileDir = join(base, 'profile')
    const repoPath = join(base, 'repo')
    const mountPath = join(base, 'ext-vol')
    const poolRoot = join(mountPath, 'pool')
    mkdirSync(profileDir, { recursive: true })
    mkdirSync(repoPath, { recursive: true })
    mkdirSync(poolRoot, { recursive: true })

    git(repoPath, ['init', '-b', 'main'])
    writeFileSync(join(repoPath, 'app.txt'), 'v1\n')
    git(repoPath, ['add', 'app.txt'])
    git(repoPath, ['commit', '-m', 'init'])
    const baseCommit = git(repoPath, ['rev-parse', 'HEAD'])

    const ownerToken = generateRemovablePoolOwnerToken()
    const poolId = 'recpool'
    const volumeUuid = 'EEEEEEEE-1111-2222-3333-444444444444'
    const commonDir = realpathSync(join(repoPath, '.git'))
    const commonStat = lstatSync(commonDir, { bigint: true })
    writeFileSync(
      join(poolRoot, REMOVABLE_POOL_MARKER_FILE),
      JSON.stringify({
        version: 1,
        poolId,
        volumeUuid,
        repoId: 'repo-rec',
        ownerToken,
        commonDirIdentity: `${commonStat.ino.toString()}:${commonStat.birthtimeNs.toString()}`,
        commonDirPath: commonDir,
        createdAt: Date.now()
      })
    )
    await loadExternalRecycleJournal(profileDir)
    const gate = getRemovableVolumeAdmissionGate(volumeUuid)
    const epoch = gate.openAdmission(1)
    const scope = { repoId: 'repo-rec', repoPath, poolId, root: poolRoot, volumeUuid }

    async function seedSlot(
      slotName: string,
      branch: string,
      detach: boolean,
      phase: ExternalRecycleEntry['phase'],
      overrides: Partial<ExternalRecycleEntry> = {}
    ): Promise<ExternalRecycleEntry> {
      const wtPath = join(poolRoot, slotName)
      const lockReason = formatRemovablePoolLockReason(poolId, slotName)
      await addWorktree(repoPath, wtPath, branch, baseCommit, false, false, {
        lockReason,
        disableCowTemplate: true
      })
      if (detach) {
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
          createdAt: pinned.checkout.createdAt
        },
        id: `entry-${slotName}`,
        generation: 1,
        instanceId: `inst-${slotName}`,
        branch: `refs/heads/${branch}`,
        baseCommit,
        keep: [],
        phase,
        operationId: `op-${slotName}`,
        configRevision: 1,
        lockReason,
        stableProof: pinned.checkout.stableProof,
        ...overrides
      }
      await writeExternalRecycleEntry(profileDir, entry)
      return entry
    }

    // 1. reserved -> idle
    const reservedEntry = await seedSlot('reuse-workspace-1', 'b-reserved', true, 'reserved')
    // 2. publishing (meta + git match) -> active
    const publishingEntry = await seedSlot(
      'reuse-workspace-2',
      'b-publishing',
      false,
      'publishing',
      {
        nextInstanceId: 'inst-pub-ok',
        nextBranch: 'b-publishing',
        nextBaseCommit: baseCommit,
        targetBranch: 'refs/heads/b-publishing',
        expectedOid: baseCommit
      }
    )
    // 3. retiring (meta gone, detached) -> idle
    const retiringEntry = await seedSlot('reuse-workspace-3', 'b-retiring', true, 'retiring')
    // 4. claiming (unsafe interrupted phase) -> pending (path stays reserved)
    const claimingEntry = await seedSlot('reuse-workspace-4', 'b-claiming', false, 'claiming')
    // 5. active-lease entry -> skipped completely!
    const liveLease = gate.acquireLease(epoch, 'op-live-lease')
    const leasedEntry = await seedSlot('reuse-workspace-5', 'b-leased', false, 'claiming', {
      operationId: liveLease.operationId
    })
    // 6. checking (original branch/head/meta/proof/lock intact) -> restores to active!
    const checkingEntry = await seedSlot('reuse-workspace-6', 'b-checking', false, 'checking', {
      checking: { head: baseCommit }
    })

    const metaById: Record<string, Pick<WorktreeMeta, 'instanceId' | 'externalRecycleBinding'>> = {
      [publishingEntry.id]: {
        instanceId: 'inst-pub-ok',
        externalRecycleBinding: {
          poolId,
          slotId: 'reuse-workspace-2',
          stableProof: publishingEntry.stableProof
        }
      },
      [checkingEntry.id]: {
        instanceId: checkingEntry.instanceId,
        externalRecycleBinding: {
          poolId,
          slotId: 'reuse-workspace-6',
          stableProof: checkingEntry.stableProof
        }
      }
    }
    const readInstance = (entry: ExternalRecycleEntry) => metaById[entry.id]

    try {
      // Single-flight concurrent invocation on the same epoch.
      const [r1, r2] = await Promise.all([
        recoverRemovablePoolTransactions({
          directory: profileDir,
          repoId: 'repo-rec',
          poolId,
          volumeUuid,
          mountEpoch: epoch,
          ownerToken,
          readInstance
        }),
        recoverRemovablePoolTransactions({
          directory: profileDir,
          repoId: 'repo-rec',
          poolId,
          volumeUuid,
          mountEpoch: epoch,
          ownerToken,
          readInstance
        })
      ])
      expect(r1).toEqual(r2)
      expect(r1.recovered).toBe(4)
      expect(r1.quarantined).toBe(1)
      expect(r1.skippedActiveLease).toBe(1)

      const byId = new Map(readExternalRecycleEntries(profileDir).map((row) => [row.id, row]))
      expect(byId.get(reservedEntry.id)?.phase).toBe('idle')
      expect(byId.get(publishingEntry.id)?.phase).toBe('active')
      expect(byId.get(retiringEntry.id)?.phase).toBe('idle')
      expect(byId.get(checkingEntry.id)?.phase).toBe('active')
      expect(byId.get(claimingEntry.id)?.phase).toBe('pending')
      expect(byId.get(claimingEntry.id)?.interruptedPhase).toBe('claiming')
      expect(byId.get(leasedEntry.id)?.phase).toBe('claiming')

      // Pending path stays reserved so new creates cannot collide with quarantined slots.
      expect(
        isReservedWorktreeCreatePath(
          { getProfileStorageDirectory: () => profileDir, getAllWorktreeMeta: () => ({}) },
          { id: 'repo-rec', path: repoPath },
          claimingEntry.checkout.path
        )
      ).toBe(true)
    } finally {
      liveLease.release()
    }
  })
})
