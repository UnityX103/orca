import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RepoUpdate } from '../../../shared/rpc-contract/projects/repo-params'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  WORKTREE_RECYCLE_EXTERNAL_IDLE_LIMIT_DEFAULT,
  worktreeRecycleSettings,
  type WorktreeRecycleExternalPoolSettings,
  type WorktreeRecycleSettings
} from '../../../shared/worktree/recycle/worktree-recycle-types'
import { sanitizeRendererSettingsUpdate } from '../../ipc/settings/renderer-settings-update'
import { setWorktreeRecycleSettings } from '../../runtime/workspaces/recycle/runtime-recycle-configuration'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { projectRepoRecycleForClient, stripRepoRecycleFields } from './repo-recycle-fields'
import {
  clearExternalJournalCacheForTests,
  externalRecycleJournalFile,
  withExternalRecycleJournal,
  writeExternalRecycleEntry,
  type ExternalRecycleEntry
} from './worktree-recycle-external-journal'
import { validateRecycleSettings } from './worktree-recycle-rule'

const externalPool: WorktreeRecycleExternalPoolSettings = {
  enabled: true,
  poolId: 'pool-apfs-1',
  volumeUuid: 'BC56EA56-DD81-433B-B4DC-5C935591A4F9',
  mountPath: '/Volumes/ExternalSSD',
  rootPath: '/Volumes/ExternalSSD/orca-pool',
  rootFileId: '12345678',
  rootBirthNs: '1700000000000000000',
  idleLimit: WORKTREE_RECYCLE_EXTERNAL_IDLE_LIMIT_DEFAULT
}

const settings: WorktreeRecycleSettings = {
  enabled: true,
  cleanupOrder: 'oldest',
  idleLimit: 2,
  ruleScript: 'local rule',
  externalPool
}

const tempDirs: string[] = []

afterEach(async () => {
  clearExternalJournalCacheForTests()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

function makeMemoryStore(args: { repo: Repo; profileDir: string; failFlush?: boolean }): {
  store: RuntimeStore
  hostSettings: { nativeWorktreeRecycleEnabled: boolean }
} {
  const hostSettings = { nativeWorktreeRecycleEnabled: true }
  const currentRepo = { ...args.repo }
  const store = {
    getProfileStorageDirectory: () => args.profileDir,
    getSettings: () => hostSettings,
    getRepos: () => [currentRepo],
    updateRepo: (target: Repo, patch: Partial<Repo>) => {
      if (target.id !== currentRepo.id) {
        return null
      }
      Object.assign(currentRepo, patch)
      return currentRepo
    },
    runDurableMutation: async <T>(
      fn: () => { value: T; persist?: boolean; rollback?: () => void }
    ): Promise<T> => {
      const outcome = fn()
      if (outcome.persist !== false && args.failFlush) {
        outcome.rollback?.()
        throw new Error('SQLite flush failed')
      }
      return outcome.value
    }
  } as unknown as RuntimeStore
  return { store, hostSettings }
}

function makeExternalEntry(repoId: string, poolId: string): ExternalRecycleEntry {
  return {
    hostId: 'local',
    scope: {
      repoId,
      repoPath: '/Users/dev/repo',
      poolId,
      root: externalPool.rootPath,
      volumeUuid: externalPool.volumeUuid
    },
    checkout: {
      path: `${externalPool.rootPath}/slot-1`,
      physicalPath: `${externalPool.rootPath}/slot-1`,
      rootFileId: externalPool.rootFileId,
      rootBirthNs: externalPool.rootBirthNs,
      checkoutIno: '9001',
      checkoutBirthNs: '1700000000100000000',
      admin: '/Users/dev/repo/.git/worktrees/slot-1',
      adminIno: '9002',
      adminBirthNs: '1700000000200000000',
      marker: '/Users/dev/repo/.git/worktrees/slot-1#9003',
      createdAt: 1700000000000
    },
    id: '550e8400-e29b-41d4-a716-446655440000',
    generation: 1,
    instanceId: 'inst-1',
    branch: 'feat/demo',
    baseCommit: 'a'.repeat(40),
    keep: ['cache'],
    phase: 'idle',
    operationId: 'op-1',
    configRevision: 1,
    lockReason: `orca:removable:${poolId}:slot-1`,
    stableProof: {
      checkoutIno: '9001',
      checkoutBirthNs: '1700000000100000000',
      adminIno: '9002',
      adminBirthNs: '1700000000200000000',
      marker: '/Users/dev/repo/.git/worktrees/slot-1#9003',
      lockReason: `orca:removable:${poolId}:slot-1`
    }
  }
}

describe('repo recycle fields, external pool redaction, validation, and rollback', () => {
  it('keeps recycle and external pool fields out of generic updates, client projections, and renderer settings', () => {
    const updates = {
      displayName: 'Renamed',
      worktreeRecycle: settings,
      worktreeRecycleApprovedRuleHash: 'a'.repeat(64)
    }
    expect(stripRepoRecycleFields(updates)).toEqual({ displayName: 'Renamed' })
    expect(RepoUpdate.parse({ repo: 'fixture', updates }).updates).toEqual({
      displayName: 'Renamed'
    })

    const row: Repo = {
      id: 'fixture',
      path: '/Users/dev/fixture',
      displayName: 'Fixture',
      badgeColor: '',
      addedAt: 0,
      worktreeRecycle: settings,
      worktreeRecycleApprovedRuleHash: 'a'.repeat(64)
    }
    const projected = projectRepoRecycleForClient(row)
    const serialized = JSON.stringify(projected)
    expect(projected.worktreeRecycle).toEqual({
      enabled: true,
      cleanupOrder: 'oldest',
      idleLimit: 2,
      ruleScript: ''
    })
    expect(projected).not.toHaveProperty('worktreeRecycleApprovedRuleHash')
    expect(serialized).not.toContain(externalPool.volumeUuid)
    expect(serialized).not.toContain(externalPool.rootPath)
    expect(serialized).not.toContain(externalPool.rootFileId)
    expect(serialized).not.toContain(externalPool.rootBirthNs)
    expect(row.worktreeRecycle?.externalPool?.volumeUuid).toBe(externalPool.volumeUuid)

    const sanitizedRenderer = sanitizeRendererSettingsUpdate({
      nativeWorktreeRecycleEnabled: true,
      externalPool: externalPool as never,
      worktreeRecycleExternalPool: externalPool as never
    } as never)
    expect(sanitizedRenderer).not.toHaveProperty('nativeWorktreeRecycleEnabled')
    expect(sanitizedRenderer).not.toHaveProperty('externalPool')
    expect(sanitizedRenderer).not.toHaveProperty('worktreeRecycleExternalPool')
  })

  it('preserves legacy idleLimit=0 and validates dual-tier positive limits and resident host boundaries', () => {
    // Legacy single-pool profile with idleLimit: 0 must not be rewritten to 2.
    const legacy = worktreeRecycleSettings({ enabled: true, idleLimit: 0 })
    expect(legacy.idleLimit).toBe(0)
    expect(() => validateRecycleSettings(legacy)).not.toThrow()

    // Enabling dual-tier requires project recycling enabled and both limits > 0.
    expect(() =>
      validateRecycleSettings(
        worktreeRecycleSettings({ enabled: true, idleLimit: 0, externalPool })
      )
    ).toThrow(/positive integer/)
    expect(() =>
      validateRecycleSettings(
        worktreeRecycleSettings({
          enabled: true,
          idleLimit: 2,
          externalPool: { ...externalPool, idleLimit: 0 }
        })
      )
    ).toThrow(/positive integer/)
    expect(() =>
      validateRecycleSettings(
        worktreeRecycleSettings({ enabled: false, idleLimit: 2, externalPool })
      )
    ).toThrow(/project recycling to be enabled/)

    // Host boundary checks: darwin only, single Git repo, resident paths outside external volume.
    expect(() =>
      validateRecycleSettings(settings, {
        platform: 'linux',
        repo: { id: 'r1', path: '/Users/dev/repo' }
      })
    ).toThrow(/macOS/)
    expect(() =>
      validateRecycleSettings(settings, {
        platform: 'darwin',
        repo: { id: 'r1', path: '/Users/dev/folder', kind: 'folder' }
      })
    ).toThrow(/single Git repository/)
    expect(() =>
      validateRecycleSettings(settings, {
        platform: 'darwin',
        repo: { id: 'r1', path: '/Volumes/ExternalSSD/repo' }
      })
    ).toThrow(/resident storage/)
    expect(() =>
      validateRecycleSettings(settings, {
        platform: 'darwin',
        repo: { id: 'r1', path: '/Users/dev/repo' },
        localFallbackRoot: '/Volumes/ExternalSSD/fallback'
      })
    ).toThrow(/resident storage/)
  })

  it('preserves externalPool for older clients, blocks rebind/unbind with owned records, rolls back failed flushes, and avoids empty external journal files', async () => {
    const profileDir = await mkdtemp(join(tmpdir(), 'orca-ext-config-'))
    tempDirs.push(profileDir)
    const repo: Repo = {
      id: 'fixture',
      path: '/Users/dev/repo',
      displayName: 'Fixture',
      badgeColor: '',
      addedAt: 0,
      worktreeRecycle: settings
    }

    // 1. Old client saving without externalPool keeps existing externalPool intact.
    const { store, hostSettings } = makeMemoryStore({ repo, profileDir })
    await setWorktreeRecycleSettings(
      store,
      repo.id,
      { enabled: true, idleLimit: 3, cleanupOrder: 'newest', ruleScript: '' },
      { externalPoolHostContext: { platform: 'darwin' } }
    )
    expect(store.getRepos()[0]?.worktreeRecycle?.idleLimit).toBe(3)
    expect(store.getRepos()[0]?.worktreeRecycle?.externalPool).toEqual(externalPool)
    // No external entries written -> external journal file must not be created.
    expect(existsSync(externalRecycleJournalFile(profileDir))).toBe(false)

    // 2. Disabling externalPool stops scheduling only while preserving binding identity.
    await setWorktreeRecycleSettings(
      store,
      repo.id,
      {
        enabled: true,
        idleLimit: 3,
        cleanupOrder: 'newest',
        ruleScript: '',
        externalPool: { ...externalPool, enabled: false }
      },
      { externalPoolHostContext: { platform: 'darwin' } }
    )
    expect(store.getRepos()[0]?.worktreeRecycle?.externalPool).toEqual({
      ...externalPool,
      enabled: false
    })

    // 3. Owned external journal entry blocks direct rebind and explicit unbind.
    await withExternalRecycleJournal(profileDir, async () => {
      await writeExternalRecycleEntry(profileDir, makeExternalEntry(repo.id, externalPool.poolId))
    })
    expect(existsSync(externalRecycleJournalFile(profileDir))).toBe(true)

    await expect(
      setWorktreeRecycleSettings(
        store,
        repo.id,
        {
          enabled: true,
          idleLimit: 3,
          cleanupOrder: 'oldest',
          ruleScript: '',
          externalPool: { ...externalPool, poolId: 'pool-other' }
        },
        { externalPoolHostContext: { platform: 'darwin' } }
      )
    ).rejects.toThrow(/Cannot rebind or unbind/)

    await expect(
      setWorktreeRecycleSettings(
        store,
        repo.id,
        { enabled: true, idleLimit: 3, cleanupOrder: 'oldest', ruleScript: '' },
        { unbindExternalPool: true, externalPoolHostContext: { platform: 'darwin' } }
      )
    ).rejects.toThrow(/Cannot rebind or unbind/)

    // 4. Forced durable flush failure rolls back in-memory repo state and leaves host toggle intact.
    const failing = makeMemoryStore({
      repo: store.getRepos()[0]!,
      profileDir,
      failFlush: true
    })
    const beforeRollback = failing.store.getRepos()[0]?.worktreeRecycle
    await expect(
      setWorktreeRecycleSettings(
        failing.store,
        repo.id,
        {
          enabled: true,
          idleLimit: 4,
          cleanupOrder: 'oldest',
          ruleScript: '',
          externalPool: { ...externalPool, enabled: false, idleLimit: 8 }
        },
        { externalPoolHostContext: { platform: 'darwin' } }
      )
    ).rejects.toThrow(/SQLite flush failed/)
    expect(failing.store.getRepos()[0]?.worktreeRecycle).toEqual(beforeRollback)
    expect(failing.hostSettings.nativeWorktreeRecycleEnabled).toBe(true)
    expect(hostSettings.nativeWorktreeRecycleEnabled).toBe(true)
  })
})
