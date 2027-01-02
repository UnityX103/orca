import { randomUUID } from 'node:crypto'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  worktreeRecycleSettings,
  type WorktreePoolSelection,
  type WorktreePoolStatus
} from '../../../shared/worktree/recycle/worktree-recycle-types'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { removeWorktree } from '../../git/worktrees/removal/worktree-removal'
import { bumpWorktreeScanGeneration } from '../../git/worktrees/catalog/worktree-scan-cache'
import {
  assertWorktreeDoesNotContainRegisteredWorktree,
  isWorktreePathMissing
} from '../removal/worktree-removal-safety'
import {
  getRemovableVolumeAdmissionGate,
  runWithRemovablePoolLockStage
} from './removable-pool-admission'
import { verifyRemovableRecycleCheckout } from './removable-pool-checkout-proof'
import { inspectRemovableWorktreeLock, releaseExactOwnedRemovableLock } from './removable-pool-lock'
import { getRemovablePoolRuntimeState } from './removable-pool-runtime-state'
import {
  getExternalEntryMountSnapshot,
  readExternalRecycleEntries,
  withExternalRecycleJournal,
  writeExternalRecycleEntry,
  type ExternalRecycleEntry
} from './worktree-recycle-external-journal'
import { readRecycleGitPaths } from './worktree-recycle-git'
import { buildRecyclePlan } from './worktree-recycle-manifest'
import { recycleAuditScope } from './worktree-recycle-pool-state'
import { recycleEvictionPreview } from './worktree-recycle-eviction'
import {
  assertNoSubmoduleOrGitlink,
  externalRecyclePoolStatus,
  quarantineExternalRecycleEntry
} from './removable-pool-park'

export {
  assertNoSubmoduleOrGitlink,
  externalPoolKey,
  externalRecyclePoolStatus,
  parkExternalWorkspaceForRecycle
} from './removable-pool-park'

/**
 * Narrow managed external pool eviction: strictly online volume, valid admission lease,
 * matching poolKey + preview, idle-only, proof + no-nested-worktree + no-submodule + owned-lock
 * re-verification right before releasing ONLY the exact owned lock and running pinned removeWorktree.
 */
export async function evictExternalRecycledWorktrees(args: {
  directory: string
  getRepo: () => Repo
  assertAvailable: () => void
  mountEpoch: number
  ownerToken: string
  selected: WorktreePoolSelection[]
  preview: string
  assertUnused: (path: string) => Promise<void>
}): Promise<{
  pool: WorktreePoolStatus
  failures: { path: string; reason: string }[]
  evictedCount: number
}> {
  const initialRepo = args.getRepo()
  const ext = worktreeRecycleSettings(initialRepo.worktreeRecycle).externalPool
  if (!ext) {
    throw new Error('No external APFS recycle pool is configured for this repository.')
  }
  const runtime = getRemovablePoolRuntimeState(initialRepo.id, ext.poolId)
  if (runtime && runtime.state !== 'online') {
    throw new Error(`External APFS pool "${ext.poolId}" is ${runtime.state}; refusing eviction.`)
  }
  const operationId = randomUUID()
  const gate = getRemovableVolumeAdmissionGate(ext.volumeUuid)
  const lease = gate.acquireLease(args.mountEpoch, operationId)

  try {
    return await runWithRemovablePoolLockStage('volume-admission', () =>
      withExternalRecycleJournal(args.directory, async () => {
        args.assertAvailable()
        if (!lease.isValid()) {
          throw new Error('External volume lease invalidated before eviction.')
        }
        const repo = args.getRepo()
        const status = externalRecyclePoolStatus(args.directory, repo)
        if (
          !status ||
          !status.enabled ||
          status.excess === 0 ||
          args.preview !== recycleEvictionPreview(status) ||
          args.selected.length !== status.excess ||
          new Set(args.selected.map((row) => row.id)).size !== args.selected.length ||
          args.selected.some((pick) => pick.poolKey && pick.poolKey !== status.poolKey)
        ) {
          throw new Error(
            'External pool capacity changed or selection mismatched. Refresh cleanup.'
          )
        }
        const candidates = readExternalRecycleEntries(args.directory)
        const entries = args.selected.map((pick) => {
          const idle = status.directories.find(
            (row) =>
              row.id === pick.id && row.generation === pick.generation && row.state === 'idle'
          )
          const entry = candidates.find(
            (row) =>
              row.id === pick.id &&
              row.generation === pick.generation &&
              row.scope.poolId === ext.poolId
          )
          if (!idle || !entry || entry.phase !== 'idle') {
            throw new Error('A selected external pool directory changed. Refresh cleanup.')
          }
          return entry
        })

        const failures: { path: string; reason: string }[] = []
        let evictedCount = 0
        for (const entry of entries) {
          const { scope, checkout } = entry
          const operation: ExternalRecycleEntry = {
            ...entry,
            phase: 'evicting',
            operationId
          }
          let evicting = false
          try {
            if (!lease.isValid()) {
              throw new Error('External volume lease invalidated during eviction.')
            }
            args.assertAvailable()
            await args.assertUnused(checkout.path)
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
              ownerToken: args.ownerToken,
              expectedOwnerToken: args.ownerToken,
              expectedRootFileId: checkout.rootFileId,
              expectedRootBirthNs: checkout.rootBirthNs,
              expectedProof: entry.stableProof,
              expectedGit: { detached: true, allowedHeads: [entry.baseCommit] },
              mountEpoch: args.mountEpoch,
              previousDevSnapshot: getExternalEntryMountSnapshot(entry.id)?.dev
            })
            await buildRecyclePlan(
              await recycleAuditScope(repo, checkout.physicalPath),
              { keep: entry.keep, clean: [], declared: entry.declared },
              await readRecycleGitPaths(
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
                entry.baseCommit
              )
            )
            await writeExternalRecycleEntry(args.directory, operation)
            evicting = true

            await removeWorktree(scope.repoPath, checkout.path, true, {
              deleteBranch: false,
              knownRemovedWorktree: { branch: '', head: entry.baseCommit },
              expectedMarker: entry.stableProof.marker,
              removePinnedCheckoutOnHost: {
                marker: entry.stableProof.marker,
                root: `${verified.dev}:${entry.stableProof.checkoutIno}`
              },
              beforeCheckoutDelete: async () => {
                if (!lease.isValid()) {
                  throw new Error('External volume lease invalidated immediately before delete.')
                }
                args.assertAvailable()
                await args.assertUnused(checkout.path)
                const current = await readWorktreeList(scope.repoPath)
                assertWorktreeDoesNotContainRegisteredWorktree(checkout.path, current)
                await assertNoSubmoduleOrGitlink(checkout.path)
                await verifyRemovableRecycleCheckout({
                  repoPath: scope.repoPath,
                  rootPath: scope.root,
                  checkoutPath: checkout.path,
                  adminPath: checkout.admin,
                  volumeUuid: scope.volumeUuid,
                  expectedVolumeUuid: scope.volumeUuid,
                  ownerToken: args.ownerToken,
                  expectedOwnerToken: args.ownerToken,
                  expectedRootFileId: checkout.rootFileId,
                  expectedRootBirthNs: checkout.rootBirthNs,
                  expectedProof: entry.stableProof,
                  expectedGit: { detached: true, allowedHeads: [entry.baseCommit] },
                  mountEpoch: args.mountEpoch,
                  previousDevSnapshot: verified.dev
                })
                await releaseExactOwnedRemovableLock(checkout.admin, entry.lockReason)
              }
            })
            if (!(await isWorktreePathMissing(checkout.path))) {
              throw new Error(
                'Git removed the registration but left the external checkout on disk.'
              )
            }
            await writeExternalRecycleEntry(args.directory, { ...entry, phase: 'evicted' })
            bumpWorktreeScanGeneration(scope.repoPath)
            evictedCount += 1
          } catch (error) {
            if (evicting) {
              const lockStatus = await inspectRemovableWorktreeLock(
                checkout.admin,
                entry.lockReason
              ).catch(() => ({ status: 'missing' as const }))
              await (lockStatus.status === 'owned'
                ? writeExternalRecycleEntry(args.directory, entry)
                : quarantineExternalRecycleEntry(args.directory, operation, error))
            }
            failures.push({
              path: checkout.path,
              reason: error instanceof Error ? error.message : String(error)
            })
          }
        }
        return {
          pool: externalRecyclePoolStatus(args.directory, args.getRepo())!,
          failures,
          evictedCount
        }
      })
    )
  } finally {
    lease.release()
  }
}

/**
 * Narrow managed online deletion for an active external checkout.
 * Never weakens generic lock checks: verifies online lease, proof, no nested worktree, and exact
 * owned `orca:removable:` lock right before releasing only that lock and running pinned delete.
 */
export async function deleteManagedExternalWorktree(args: {
  directory: string
  entry: ExternalRecycleEntry
  mountEpoch: number
  ownerToken: string
  deleteBranch?: boolean
  assertUnused: (path: string) => Promise<void>
}): Promise<void> {
  const { directory, entry, mountEpoch, ownerToken } = args
  const { scope, checkout } = entry
  const runtime = getRemovablePoolRuntimeState(scope.repoId, scope.poolId)
  if (runtime && runtime.state !== 'online') {
    throw new Error(`External APFS pool "${scope.poolId}" is ${runtime.state}; cannot delete.`)
  }
  const operationId = randomUUID()
  const gate = getRemovableVolumeAdmissionGate(scope.volumeUuid)
  const lease = gate.acquireLease(mountEpoch, operationId)
  try {
    await runWithRemovablePoolLockStage('volume-admission', () =>
      withExternalRecycleJournal(directory, async () => {
        if (!lease.isValid()) {
          throw new Error('External volume lease invalidated before managed delete.')
        }
        await args.assertUnused(checkout.path)
        const listing = await readWorktreeList(scope.repoPath)
        assertWorktreeDoesNotContainRegisteredWorktree(checkout.path, listing)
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
        const removing: ExternalRecycleEntry = { ...entry, phase: 'removing', operationId }
        await writeExternalRecycleEntry(directory, removing)
        try {
          await removeWorktree(scope.repoPath, checkout.path, false, {
            deleteBranch: args.deleteBranch === true,
            // Owned permanent lock is verified and released atomically inside beforeCheckoutDelete.
            knownRemovedWorktree: { branch: verified.branch, head: verified.head },
            expectedMarker: entry.stableProof.marker,
            removePinnedCheckoutOnHost: {
              marker: entry.stableProof.marker,
              root: `${verified.dev}:${entry.stableProof.checkoutIno}`
            },
            beforeCheckoutDelete: async () => {
              if (!lease.isValid()) {
                throw new Error('External volume lease invalidated immediately before delete.')
              }
              await args.assertUnused(checkout.path)
              const current = await readWorktreeList(scope.repoPath)
              assertWorktreeDoesNotContainRegisteredWorktree(checkout.path, current)
              await releaseExactOwnedRemovableLock(checkout.admin, entry.lockReason)
            }
          })
          await writeExternalRecycleEntry(directory, { ...entry, phase: 'evicted' })
          bumpWorktreeScanGeneration(scope.repoPath)
        } catch (error) {
          const lock = await inspectRemovableWorktreeLock(checkout.admin, entry.lockReason).catch(
            () => ({ status: 'missing' as const })
          )
          await (lock.status === 'owned'
            ? writeExternalRecycleEntry(directory, entry)
            : quarantineExternalRecycleEntry(directory, removing, error))
          throw error
        }
      })
    )
  } finally {
    lease.release()
  }
}
