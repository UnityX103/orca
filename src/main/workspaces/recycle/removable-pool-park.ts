import { randomUUID } from 'node:crypto'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  worktreeRecycleSettings,
  type WorktreePoolStatus
} from '../../../shared/worktree/recycle/worktree-recycle-types'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { bumpWorktreeScanGeneration } from '../../git/worktrees/catalog/worktree-scan-cache'
import { assertWorktreeDoesNotContainRegisteredWorktree } from '../removal/worktree-removal-safety'
import {
  getRemovableVolumeAdmissionGate,
  runWithRemovablePoolLockStage
} from './removable-pool-admission'
import { verifyRemovableRecycleCheckout } from './removable-pool-checkout-proof'
import { inspectRemovableWorktreeLock } from './removable-pool-lock'
import { getRemovablePoolRuntimeState } from './removable-pool-runtime-state'
import {
  getExternalEntryMountSnapshot,
  readExternalRecycleEntries,
  setExternalEntryMountSnapshot,
  withExternalRecycleJournal,
  writeExternalRecycleEntry,
  type ExternalRecycleEntry
} from './worktree-recycle-external-journal'
import { readRecycleGitPaths, recycleGit, resolveRecycleCommit } from './worktree-recycle-git'
import { applyRecyclePlan, buildRecyclePlan } from './worktree-recycle-manifest'
import { recycleAuditScope } from './worktree-recycle-pool-state'
import { recycleEvictionPreview } from './worktree-recycle-eviction'
import { evictExternalRecycledWorktrees } from './removable-pool-eviction'

export function externalPoolKey(poolId: string): `external:${string}` {
  return `external:${poolId}`
}

export async function assertNoSubmoduleOrGitlink(checkoutPath: string): Promise<void> {
  const stage = await recycleGit(checkoutPath, ['ls-files', '--stage'], { timeout: 15_000 })
  if (/^160000\s/m.test(stage.stdout)) {
    throw new Error(
      `Checkout ${checkoutPath} contains a Git submodule or gitlink; refusing automatic external recycle/eviction.`
    )
  }
}

export function externalRecyclePoolStatus(
  directory: string | undefined,
  repo: Pick<Repo, 'id' | 'worktreeRecycle'> & { path?: string }
): WorktreePoolStatus | null {
  const settings = worktreeRecycleSettings(repo.worktreeRecycle)
  const ext = settings.externalPool
  if (!ext) {
    return null
  }
  const poolKey = externalPoolKey(ext.poolId)
  const cleanupOrder = ext.cleanupOrder ?? settings.cleanupOrder
  const rows = (directory ? readExternalRecycleEntries(directory) : []).filter(
    (row) =>
      row.scope.repoId === repo.id &&
      row.scope.poolId === ext.poolId &&
      (repo.path === undefined || areWorktreePathsEqual(row.scope.repoPath, repo.path)) &&
      row.phase !== 'active' &&
      row.phase !== 'evicted'
  )
  const idle = rows
    .filter((row) => row.phase === 'idle')
    .toSorted(
      (left, right) =>
        (cleanupOrder === 'newest' ? -1 : 1) *
        (left.checkout.createdAt - right.checkout.createdAt || left.id.localeCompare(right.id))
    )
  const enabled = settings.enabled && ext.enabled && ext.idleLimit > 0
  const excess = enabled ? Math.max(0, idle.length - ext.idleLimit) : 0
  return {
    poolKey,
    enabled,
    limit: ext.idleLimit,
    excess,
    directories: [...idle, ...rows.filter((row) => row.phase !== 'idle')].map((row) => ({
      poolKey,
      id: row.id,
      generation: row.generation,
      path: row.checkout.path,
      root: row.scope.root,
      createdAt: row.checkout.createdAt,
      branch: row.branch,
      baseCommit: row.baseCommit,
      state: row.phase === 'idle' ? 'idle' : 'pending',
      ...(row.phase === 'idle'
        ? {}
        : {
            diagnostic:
              row.diagnostic ?? `Incomplete external Git recycle transaction (${row.phase}).`
          })
    })),
    suggested: idle.slice(0, excess).map(({ id, generation }) => ({ poolKey, id, generation }))
  }
}

export async function quarantineExternalRecycleEntry(
  directory: string,
  entry: ExternalRecycleEntry,
  error: unknown
): Promise<void> {
  const detail = error instanceof Error ? error.message : String(error)
  await writeExternalRecycleEntry(directory, {
    ...entry,
    phase: 'pending',
    interruptedPhase: entry.interruptedPhase ?? entry.phase,
    diagnostic: `${entry.phase}: ${detail}`.slice(0, 1600)
  })
}

export async function parkExternalWorkspaceForRecycle(args: {
  directory: string
  repo: Repo
  entry: ExternalRecycleEntry
  baseRef: string
  mountEpoch: number
  ownerToken: string
  keep: readonly string[]
  declared?: boolean
  assertUnused: (path: string) => Promise<void>
  quiesce: () => Promise<{ finish: (removed: boolean) => Promise<void> }>
  retire: () => Promise<void>
  autoTrimExcess?: boolean
}): Promise<{
  parkedPath: string
  clean: string[]
  pool: WorktreePoolStatus
  trimmedCount: number
}> {
  const { directory, repo, entry, baseRef, mountEpoch, ownerToken } = args
  const { scope, checkout } = entry
  const runtime = getRemovablePoolRuntimeState(repo.id, scope.poolId)
  if (runtime && runtime.state !== 'online') {
    throw new Error(`External APFS pool "${scope.poolId}" is ${runtime.state}; cannot recycle.`)
  }
  const operationId = randomUUID()
  const gate = getRemovableVolumeAdmissionGate(scope.volumeUuid)
  const lease = gate.acquireLease(mountEpoch, operationId)

  let parkedEntry: ExternalRecycleEntry | undefined
  let cleanedPaths: string[] = []
  try {
    await runWithRemovablePoolLockStage('volume-admission', () =>
      withExternalRecycleJournal(directory, async () => {
        if (!lease.isValid()) {
          throw new Error('External volume lease invalidated before park started.')
        }
        const listing = await readWorktreeList(scope.repoPath)
        assertWorktreeDoesNotContainRegisteredWorktree(checkout.path, listing)
        await assertNoSubmoduleOrGitlink(checkout.path)
        const verified = await verifyRemovableRecycleCheckout({
          repoPath: scope.repoPath,
          rootPath: scope.root,
          checkoutPath: checkout.path,
          adminPath: checkout.admin,
          volumeUuid: scope.volumeUuid,
          expectedVolumeUuid: scope.volumeUuid,
          ownerToken,
          expectedOwnerToken: ownerToken,
          expectedRootFileId: checkout.rootFileId,
          expectedRootBirthNs: checkout.rootBirthNs,
          expectedProof: entry.stableProof,
          expectedGit: { branch: entry.branch },
          mountEpoch,
          previousDevSnapshot: getExternalEntryMountSnapshot(entry.id)?.dev
        })
        setExternalEntryMountSnapshot(entry.id, {
          mountEpoch: verified.mountEpoch,
          dev: verified.dev,
          observedAt: Date.now()
        })
        const commit = await resolveRecycleCommit(scope.repoPath, baseRef)
        const gitPaths = await readRecycleGitPaths(
          {
            path: checkout.path,
            physicalPath: checkout.physicalPath,
            identity: `${checkout.checkoutIno}:${checkout.checkoutBirthNs}`,
            rootIdentity: `${checkout.rootFileId}:${checkout.rootBirthNs}`,
            admin: checkout.admin,
            adminIdentity: `${checkout.adminIno}:${checkout.adminBirthNs}`,
            marker: checkout.marker,
            createdAt: checkout.createdAt
          },
          commit
        )
        const plan = await buildRecyclePlan(
          await recycleAuditScope(repo, checkout.physicalPath),
          { keep: [...args.keep], clean: [], declared: args.declared },
          gitPaths
        )
        cleanedPaths = plan.clean.map((item) => item.path)

        const watchingGate = await args.quiesce()
        let retired = false
        try {
          await args.assertUnused(checkout.path)
          const checkingEntry: ExternalRecycleEntry = {
            ...entry,
            phase: 'checking',
            operationId,
            checking: { head: verified.head }
          }
          await writeExternalRecycleEntry(directory, checkingEntry)

          const cleaningEntry: ExternalRecycleEntry = {
            ...checkingEntry,
            phase: 'cleaning',
            baseCommit: commit,
            keep: [...args.keep],
            declared: args.declared ?? entry.declared
          }
          await writeExternalRecycleEntry(directory, cleaningEntry)

          await applyRecyclePlan(checkout.physicalPath, plan, async () => {
            if (!lease.isValid()) {
              throw new Error('External volume lease invalidated during clean.')
            }
            await verifyRemovableRecycleCheckout({
              repoPath: scope.repoPath,
              rootPath: scope.root,
              checkoutPath: checkout.path,
              adminPath: checkout.admin,
              volumeUuid: scope.volumeUuid,
              expectedVolumeUuid: scope.volumeUuid,
              ownerToken,
              expectedOwnerToken: ownerToken,
              expectedRootFileId: checkout.rootFileId,
              expectedRootBirthNs: checkout.rootBirthNs,
              expectedProof: entry.stableProof,
              expectedGit: { branch: entry.branch },
              mountEpoch,
              previousDevSnapshot: verified.dev
            })
          })
          await recycleGit(
            checkout.path,
            ['checkout', '--detach', '--no-recurse-submodules', commit, '--'],
            { timeout: 180_000 }
          )

          // Permanent lock stays intact; external fixed slot skips rename/migration.
          const lock = await inspectRemovableWorktreeLock(checkout.admin, entry.lockReason)
          if (lock.status !== 'owned') {
            throw new Error(`Permanent external lock changed during park (${lock.status}).`)
          }

          const retiringEntry: ExternalRecycleEntry = {
            ...cleaningEntry,
            phase: 'retiring'
          }
          await writeExternalRecycleEntry(directory, retiringEntry)
          await args.retire()
          retired = true

          parkedEntry = {
            ...retiringEntry,
            phase: 'idle',
            generation: entry.generation + 1,
            checking: undefined,
            nextInstanceId: undefined,
            nextBranch: undefined,
            nextBaseCommit: undefined,
            targetBranch: undefined,
            expectedOid: undefined,
            diagnostic: undefined,
            interruptedPhase: undefined
          }
          await writeExternalRecycleEntry(directory, parkedEntry)
          bumpWorktreeScanGeneration(scope.repoPath)
        } catch (error) {
          if (!retired) {
            await quarantineExternalRecycleEntry(directory, entry, error)
          }
          throw error
        } finally {
          await watchingGate.finish(retired)
        }
      })
    )
  } finally {
    lease.release()
  }

  let status = externalRecyclePoolStatus(directory, repo)!
  let trimmedCount = 0
  if (args.autoTrimExcess && status.enabled && status.excess > 0 && status.suggested.length > 0) {
    const preview = recycleEvictionPreview(status)
    const trim = await evictExternalRecycledWorktrees({
      directory,
      getRepo: () => repo,
      assertAvailable: () => {
        const live = getRemovablePoolRuntimeState(repo.id, scope.poolId)
        if (live && live.state !== 'online') {
          throw new Error(`External pool "${scope.poolId}" went ${live.state} before trim.`)
        }
      },
      mountEpoch,
      ownerToken,
      selected: status.suggested,
      preview,
      assertUnused: args.assertUnused
    })
    status = trim.pool
    trimmedCount = trim.evictedCount
  }
  return {
    parkedPath: parkedEntry?.checkout.path ?? checkout.path,
    clean: cleanedPaths,
    pool: status,
    trimmedCount
  }
}
