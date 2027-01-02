import {
  WORKTREE_RECYCLE_ESTIMATE_LIMIT,
  type WorktreePoolSelection,
  type WorktreePoolStatus
} from '../../../shared/worktree/recycle/worktree-recycle-types'
import { estimateLocalWorkspaceSize } from '../space-analysis/workspace-space-local-scan'
import { verifyRecycleCheckout } from './worktree-recycle-git'
import { getRecycleEntry } from './worktree-recycle-journal'
import { getExternalRecycleEntry } from './worktree-recycle-external-journal'
import { getRemovablePoolRuntimeState } from './removable-pool-runtime-state'

export async function estimateIdleRecycleSizes(
  directory: string,
  repoId: string,
  pool: WorktreePoolStatus,
  selected: WorktreePoolSelection[]
): Promise<void> {
  const signal = AbortSignal.timeout(2_000)
  const poolKey = pool.poolKey ?? 'local'
  const candidates = new Map(
    selected
      .filter((item) => !item.poolKey || item.poolKey === poolKey)
      .slice(0, WORKTREE_RECYCLE_ESTIMATE_LIMIT)
      .map(({ id, generation }) => [id, generation])
  )
  for (const row of pool.directories) {
    if (signal.aborted) {
      break
    }
    if (row.state !== 'idle' || candidates.get(row.id) !== row.generation) {
      continue
    }
    if (poolKey.startsWith('external:')) {
      const extEntry = getExternalRecycleEntry(directory, repoId, row.path)
      if (
        extEntry?.phase !== 'idle' ||
        extEntry.id !== row.id ||
        extEntry.generation !== row.generation ||
        getRemovablePoolRuntimeState(repoId, extEntry.scope.poolId)?.state !== 'online'
      ) {
        continue
      }
      try {
        const bytes = await estimateLocalWorkspaceSize(extEntry.checkout.physicalPath, signal)
        if (
          bytes !== undefined &&
          getExternalRecycleEntry(directory, repoId, row.path) === extEntry
        ) {
          row.estimatedBytes = bytes
        }
      } catch {
        // Estimates are advisory; removal runs its own full verification.
      }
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
