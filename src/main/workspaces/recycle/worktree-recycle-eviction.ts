import type { Repo } from '../../../shared/repository/repo-types'
import type {
  WorktreePoolSelection,
  WorktreePoolStatus
} from '../../../shared/worktree/recycle/worktree-recycle-types'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { removeWorktree } from '../../git/worktrees/removal/worktree-removal'
import {
  isWorktreePathMissing,
  assertWorktreeDoesNotContainRegisteredWorktree
} from '../removal/worktree-removal-safety'
import {
  readRecycleGitPaths,
  releaseRecycleLock,
  verifyRecycleCheckout
} from './worktree-recycle-git'
import { buildRecyclePlan } from './worktree-recycle-manifest'
import {
  readRecycleEntries,
  withRecycleJournal,
  writeRecycleEntry
} from './worktree-recycle-journal'
import {
  quarantineRecycleEntry,
  recycleAuditScope,
  recycleLockReason,
  recyclePoolStatus,
  verifyIdleRecycleEntry
} from './worktree-recycle-pool'

export function evictRecycledWorktrees(args: {
  directory: string
  getRepo: () => Repo
  assertAvailable: () => void
  selected: WorktreePoolSelection[]
  preview: string
  assertUnused: (path: string) => Promise<void>
}): Promise<{ pool: WorktreePoolStatus; failures: { path: string; reason: string }[] }> {
  return withRecycleJournal(args.directory, async () => {
    args.assertAvailable()
    const repo = args.getRepo()
    const status = recyclePoolStatus(args.directory, repo)
    if (
      !status.enabled ||
      status.excess === 0 ||
      args.preview !== recycleEvictionPreview(status) ||
      args.selected.length !== status.excess ||
      new Set(args.selected.map((row) => row.id)).size !== args.selected.length ||
      args.selected.some((pick) => pick.poolKey && pick.poolKey !== (status.poolKey ?? 'local'))
    ) {
      throw new Error('Pool capacity changed. Refresh the cleanup selection.')
    }
    const candidates = readRecycleEntries(args.directory)
    const entries = args.selected.map((pick) => {
      const idle = status.directories.find(
        (row) => row.id === pick.id && row.generation === pick.generation && row.state === 'idle'
      )
      const entry = candidates.find(
        (row) => row.id === pick.id && row.generation === pick.generation
      )
      if (!idle || !entry || entry.phase !== 'idle') {
        throw new Error('A selected pool directory changed. Refresh the cleanup selection.')
      }
      return entry
    })
    const failures: { path: string; reason: string }[] = []
    for (const entry of entries) {
      const { scope, checkout } = entry
      const operation = { ...entry, phase: 'evicting' as const }
      let evicting = false
      try {
        await verifyIdleRecycleEntry(entry)
      } catch (error) {
        await quarantineRecycleEntry(args.directory, entry, error)
        failures.push(recycleEvictionFailure(checkout.path, error))
        continue
      }
      try {
        args.assertAvailable()
        await args.assertUnused(checkout.path)
        const listing = await readWorktreeList(scope.repoPath)
        assertWorktreeDoesNotContainRegisteredWorktree(checkout.path, listing)
        await buildRecyclePlan(
          await recycleAuditScope(repo, checkout.physicalPath),
          { keep: entry.keep, clean: [], declared: entry.declared },
          await readRecycleGitPaths(checkout, entry.baseCommit)
        )
        await verifyIdleRecycleEntry(entry)
        args.assertAvailable()
        await writeRecycleEntry(args.directory, operation)
        evicting = true
        await removeWorktree(scope.repoPath, checkout.path, true, {
          deleteBranch: false,
          // The checkout is still pool-locked when entering the normal delete slot.
          knownRemovedWorktree: { branch: '', head: entry.baseCommit },
          expectedMarker: checkout.marker,
          removePinnedCheckoutOnHost: {
            marker: checkout.marker,
            root: checkout.identity.split(':').slice(0, 2).join(':')
          },
          beforeCheckoutDelete: async () => {
            await args.assertUnused(checkout.path)
            const current = await readWorktreeList(scope.repoPath)
            assertWorktreeDoesNotContainRegisteredWorktree(checkout.path, current)
            await verifyIdleRecycleEntry(entry)
            args.assertAvailable()
            await releaseRecycleLock(checkout, recycleLockReason(entry))
            await verifyRecycleCheckout(scope, checkout)
          }
        })
        if (!(await isWorktreePathMissing(checkout.path))) {
          throw new Error('Git removed the registration but left the checkout on disk.')
        }
        await writeRecycleEntry(args.directory, { ...entry, phase: 'evicted' })
        console.info('[worktree-recycle] evicted', {
          path: checkout.path,
          generation: entry.generation
        })
      } catch (error) {
        if (evicting) {
          const unchanged = await verifyIdleRecycleEntry(entry).then(
            () => true,
            () => false
          )
          await (unchanged
            ? writeRecycleEntry(args.directory, entry)
            : quarantineRecycleEntry(args.directory, operation, error))
        }
        failures.push(recycleEvictionFailure(checkout.path, error))
      }
    }
    return { pool: recyclePoolStatus(args.directory, args.getRepo()), failures }
  })
}

function recycleEvictionFailure(path: string, error: unknown) {
  return { path, reason: error instanceof Error ? error.message : String(error) }
}

export function recycleEvictionPreview(status: WorktreePoolStatus): string {
  return JSON.stringify([
    status.poolKey ?? 'local',
    status.limit,
    status.excess,
    status.suggested.map(({ id, generation }) => ({ id, generation })),
    status.directories
      .filter((row) => row.state === 'idle')
      .map(({ id, generation }) => [id, generation])
      .sort()
  ])
}
