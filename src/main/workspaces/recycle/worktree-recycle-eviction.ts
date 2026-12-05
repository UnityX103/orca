import type { Repo } from '../../../shared/repository/repo-types'
import type {
  WorktreePoolSelection,
  WorktreePoolStatus
} from '../../../shared/worktree/recycle/worktree-recycle-types'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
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
import { buildRecyclePlan, verifyRecycleCacheRemoval } from './worktree-recycle-manifest'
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
  selected: WorktreePoolSelection[]
  preview: string
  assertUnused: (path: string) => Promise<void>
}): Promise<{ pool: WorktreePoolStatus; failures: { path: string; reason: string }[] }> {
  return withRecycleJournal(args.directory, async () => {
    const repo = args.getRepo()
    const status = recyclePoolStatus(args.directory, repo)
    if (
      !status.enabled ||
      status.excess === 0 ||
      args.preview !== recycleEvictionPreview(status) ||
      args.selected.length !== status.excess ||
      new Set(args.selected.map((row) => row.id)).size !== args.selected.length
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
      try {
        await verifyIdleRecycleEntry(entry)
        await args.assertUnused(checkout.path)
        const listing = await readWorktreeList(scope.repoPath)
        assertWorktreeDoesNotContainRegisteredWorktree(checkout.path, listing)
        const plan = await buildRecyclePlan(
          await recycleAuditScope(repo, checkout.physicalPath),
          { keep: entry.keep, clean: [] },
          await readRecycleGitPaths(checkout, entry.baseCommit)
        )
        await verifyRecycleCacheRemoval(checkout.physicalPath, plan)
        await verifyIdleRecycleEntry(entry)
        await writeRecycleEntry(args.directory, operation)
        await releaseRecycleLock(checkout, recycleLockReason(entry))
        await removeWorktree(scope.repoPath, checkout.path, true, {
          deleteBranch: false,
          expectedMarker: checkout.marker,
          beforeCheckoutDelete: async () => {
            await verifyRecycleCheckout(scope, checkout)
            const current = await readWorktreeList(scope.repoPath)
            assertWorktreeDoesNotContainRegisteredWorktree(checkout.path, current)
            const row = current.find((item) => areWorktreePathsEqual(item.path, checkout.path))
            if (!row || row.locked || row.branch || row.head !== entry.baseCommit) {
              throw new Error('The pool directory changed before removal.')
            }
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
        await quarantineRecycleEntry(args.directory, operation, error)
        failures.push({
          path: checkout.path,
          reason: error instanceof Error ? error.message : String(error)
        })
      }
    }
    return { pool: recyclePoolStatus(args.directory, args.getRepo()), failures }
  })
}

export function recycleEvictionPreview(status: WorktreePoolStatus): string {
  return JSON.stringify([
    status.limit,
    status.excess,
    status.suggested,
    status.directories
      .filter((row) => row.state === 'idle')
      .map(({ id, generation }) => [id, generation])
      .sort()
  ])
}
