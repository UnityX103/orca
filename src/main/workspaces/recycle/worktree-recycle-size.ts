import {
  WORKTREE_RECYCLE_ESTIMATE_LIMIT,
  type WorktreePoolSelection,
  type WorktreePoolStatus
} from '../../../shared/worktree/recycle/worktree-recycle-types'
import { estimateLocalWorkspaceSize } from '../space-analysis/workspace-space-local-scan'
import { verifyRecycleCheckout } from './worktree-recycle-git'
import { getRecycleEntry } from './worktree-recycle-journal'

export async function estimateIdleRecycleSizes(
  directory: string,
  repoId: string,
  pool: WorktreePoolStatus,
  selected: WorktreePoolSelection[]
): Promise<void> {
  const signal = AbortSignal.timeout(2_000)
  const candidates = new Map(
    selected.slice(0, WORKTREE_RECYCLE_ESTIMATE_LIMIT).map(({ id, generation }) => [id, generation])
  )
  for (const row of pool.directories) {
    if (signal.aborted) {
      break
    }
    if (row.state !== 'idle' || candidates.get(row.id) !== row.generation) {
      continue
    }
    const entry = getRecycleEntry(directory, repoId, row.path)
    if (entry?.phase !== 'idle' || entry.id !== row.id || entry.generation !== row.generation) {
      continue
    }
    try {
      await verifyRecycleCheckout(entry.scope, entry.checkout)
      const bytes = await estimateLocalWorkspaceSize(entry.checkout.physicalPath, signal)
      await verifyRecycleCheckout(entry.scope, entry.checkout)
      if (bytes !== undefined && getRecycleEntry(directory, repoId, row.path) === entry) {
        row.estimatedBytes = bytes
      }
    } catch {
      // Estimates are advisory; removal runs its own full verification.
    }
  }
}
