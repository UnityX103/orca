import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { isWorktreePathMissing } from '../removal/worktree-removal-safety'
import {
  readRecycleEntries,
  withRecycleJournal,
  writeRecycleEntry
} from './worktree-recycle-journal'
import { quarantineRecycleEntry, verifyIdleRecycleEntry } from './worktree-recycle-pool'

const recovering = new Map<string, Promise<void>>()

/** Resume only states for which the interrupted process left no unverified filesystem writes. */
export function recoverRecycleTransactions(directory: string): Promise<void> {
  const existing = recovering.get(directory)
  if (existing) {
    return existing
  }
  const recovery = withRecycleJournal(directory, async () => {
    for (const entry of readRecycleEntries(directory)) {
      if (['idle', 'active', 'evicted', 'pending'].includes(entry.phase)) {
        continue
      }
      try {
        if (entry.phase === 'reserved') {
          await verifyIdleRecycleEntry(entry)
          await writeRecycleEntry(directory, {
            ...entry,
            phase: 'idle',
            nextInstanceId: undefined,
            nextBranch: undefined,
            nextBaseCommit: undefined
          })
          continue
        }
        const rows = await readWorktreeList(entry.scope.repoPath)
        const row = rows.find((candidate) =>
          areWorktreePathsEqual(candidate.path, entry.checkout.path)
        )
        if (
          entry.phase === 'evicting' &&
          !row &&
          (await isWorktreePathMissing(entry.checkout.path))
        ) {
          await writeRecycleEntry(directory, { ...entry, phase: 'evicted' })
          continue
        }
        const observed = row ? `${row.branch || 'detached'} at ${row.head}` : 'unregistered'
        await quarantineRecycleEntry(
          directory,
          entry,
          `Interrupted transaction, checkout is ${observed}.`
        )
      } catch (error) {
        await quarantineRecycleEntry(directory, entry, error)
      }
    }
  }).catch((error: unknown) => {
    recovering.delete(directory)
    throw error
  })
  recovering.set(directory, recovery)
  return recovery
}
