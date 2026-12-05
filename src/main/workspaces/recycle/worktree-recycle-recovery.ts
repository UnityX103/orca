import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import type { WorktreePoolSelection } from '../../../shared/worktree/recycle/worktree-recycle-types'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { bumpWorktreeScanGeneration } from '../../git/worktrees/catalog/worktree-scan-cache'
import { isWorktreePathMissing } from '../removal/worktree-removal-safety'
import {
  recycleLockAbsent,
  recycleLockMatches,
  releaseRecycleLock,
  verifyRecycleCheckout
} from './worktree-recycle-git'
import {
  readRecycleEntries,
  withRecycleJournal,
  writeRecycleEntry,
  type RecycleEntry
} from './worktree-recycle-journal'
import {
  quarantineRecycleEntry,
  recycleLockReason,
  verifyIdleRecycleEntry
} from './worktree-recycle-pool'

export type RecycleInstanceReader = (
  entry: RecycleEntry
) => Pick<WorktreeMeta, 'instanceId' | 'recycleCheckoutProof' | 'archivedCheckout'> | undefined

const recovering = new Map<string, Promise<void>>()

export function recoverRecycleTransactions(
  directory: string,
  readInstance?: RecycleInstanceReader
): Promise<void> {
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
        await reconcileInterruptedEntry(directory, entry, readInstance)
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

export function reconcilePendingRecycleEntry(args: {
  directory: string
  repoId: string
  repoPath: string
  selection: WorktreePoolSelection
  readInstance: RecycleInstanceReader
  assertUnused: (path: string) => Promise<void>
}): Promise<void> {
  return withRecycleJournal(args.directory, async () => {
    const entry = readRecycleEntries(args.directory).find(
      (row) =>
        row.phase === 'pending' &&
        row.id === args.selection.id &&
        row.generation === args.selection.generation &&
        row.scope.repoId === args.repoId &&
        areWorktreePathsEqual(row.scope.repoPath, args.repoPath)
    )
    if (!entry?.interruptedPhase || entry.interruptedPhase === 'pending') {
      throw new Error('The interrupted recycle transaction changed or has no recorded phase.')
    }
    try {
      if (
        !(await isWorktreePathMissing(entry.checkout.path)) &&
        entry.interruptedPhase !== 'checking'
      ) {
        await args.assertUnused(entry.checkout.path)
      }
      await reconcileInterruptedEntry(
        args.directory,
        { ...entry, phase: entry.interruptedPhase },
        args.readInstance,
        true
      )
    } catch (error) {
      await quarantineRecycleEntry(args.directory, entry, error)
      throw error
    }
  })
}

async function reconcileInterruptedEntry(
  directory: string,
  entry: RecycleEntry,
  readInstance: RecycleInstanceReader | undefined,
  allowOperatorRecovery = false
): Promise<void> {
  const { checkout, scope } = entry
  const recovered = { ...entry, diagnostic: undefined, interruptedPhase: undefined }
  const row = (await readWorktreeList(scope.repoPath)).find((candidate) =>
    areWorktreePathsEqual(candidate.path, checkout.path)
  )
  const meta = readInstance?.(entry)
  const proof = meta?.recycleCheckoutProof
  const proofMatches =
    proof?.marker === checkout.marker && proof.directoryIdentity === checkout.identity

  if (entry.phase === 'reserved') {
    await verifyIdleRecycleEntry(entry)
    await writeRecycleEntry(directory, {
      ...recovered,
      phase: 'idle',
      nextInstanceId: undefined,
      nextBranch: undefined,
      nextBaseCommit: undefined
    })
  } else if (
    (entry.phase === 'checking' || (entry.phase === 'parking' && allowOperatorRecovery)) &&
    meta?.instanceId === entry.instanceId &&
    !meta.archivedCheckout &&
    (proofMatches || (!proof && entry.checking !== undefined)) &&
    row?.branch === entry.branch &&
    (!entry.checking || row.head === entry.checking.head)
  ) {
    await verifyRecycleCheckout(scope, checkout)
    const reason = recycleLockReason(entry)
    if (entry.phase === 'parking' && row.lockReason === reason) {
      await releaseRecycleLock(checkout, reason)
    } else if (row.locked || !(await recycleLockAbsent(checkout))) {
      throw new Error('A Git lock appeared while resolving the recycle transaction.')
    }
    const previous = entry.checking?.previous
    // Older journals overwrote the active row before checking; keep its path history.
    const legacyActive: RecycleEntry | undefined =
      !entry.checking && entry.generation > 1
        ? { ...recovered, phase: 'active', nextInstanceId: entry.instanceId }
        : undefined
    const restored = previous ?? legacyActive
    await writeRecycleEntry(directory, restored ?? entry, restored === undefined)
  } else if (
    entry.phase === 'publishing' &&
    entry.nextInstanceId &&
    entry.nextBranch &&
    entry.nextBaseCommit &&
    meta?.instanceId === entry.nextInstanceId &&
    !meta.archivedCheckout &&
    proofMatches &&
    row?.branch === `refs/heads/${entry.nextBranch}` &&
    row.head === entry.nextBaseCommit
  ) {
    await verifyRecycleCheckout(scope, checkout)
    const reason = recycleLockReason(entry)
    if (row.lockReason === reason && (await recycleLockMatches(checkout, reason))) {
      await releaseRecycleLock(checkout, reason)
    } else if (row.locked || !(await recycleLockAbsent(checkout))) {
      throw new Error('The checkout has a different Git lock.')
    }
    await writeRecycleEntry(directory, { ...recovered, phase: 'active' })
  } else if (entry.phase === 'retiring' && readInstance && !meta) {
    await verifyIdleRecycleEntry(entry)
    await writeRecycleEntry(directory, { ...recovered, checking: undefined, phase: 'idle' })
  } else if (entry.phase === 'evicting' && !row && (await isWorktreePathMissing(checkout.path))) {
    await writeRecycleEntry(directory, { ...recovered, phase: 'evicted' })
  } else if (entry.phase === 'evicting' && allowOperatorRecovery && row?.locked) {
    await verifyIdleRecycleEntry(entry)
    await writeRecycleEntry(directory, { ...recovered, phase: 'idle' })
  } else {
    const observed = row ? `${row.branch || 'detached'} at ${row.head}` : 'unregistered'
    throw new Error(`Cannot safely resume ${entry.phase}. Git shows ${observed}.`)
  }
  bumpWorktreeScanGeneration(scope.repoPath)
}
