import { realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  areWorktreePathsEqual,
  isWorktreePathDescendant
} from '../../git/worktrees/catalog/worktree-path-comparison'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { bumpWorktreeScanGeneration } from '../../git/worktrees/catalog/worktree-scan-cache'
import {
  openWorktreeCreatePathClaim,
  resolveCreatePathAlias
} from '../creation/worktree-create-in-flight'
import {
  assertWorktreeDoesNotContainRegisteredWorktree,
  isWorktreePathMissing
} from '../removal/worktree-removal-safety'
import { recycleGit, repinMovedRecycleCheckout } from './worktree-recycle-git'
import {
  readRecycleEntries,
  recycleEntryMatchesPath,
  writeRecycleEntry,
  type RecycleEntry
} from './worktree-recycle-journal'
import {
  quarantineRecycleEntry,
  recycleLockReason,
  verifyIdleRecycleEntry
} from './worktree-recycle-pool-state'
import {
  commitMovedRecycleEntryLocked,
  isStandardRecycledSlotName,
  isValidSlotMoveTargetPath,
  MAX_RECYCLED_SLOT_INDEX,
  RECYCLED_WORKSPACE_SLOT_PREFIX
} from './worktree-recycle-slot-state'

export {
  commitMovedRecycleEntryLocked,
  isStandardRecycledSlotName,
  isValidSlotMoveTargetPath,
  MAX_RECYCLED_SLOT_INDEX,
  parseRecycledSlotIndex,
  RECYCLED_WORKSPACE_SLOT_PREFIX
} from './worktree-recycle-slot-state'

export type SlotMoveGuards = {
  assertUnused?: (path: string) => Promise<void>
  isReservedPath?: (path: string, aliasPath?: string) => boolean
  hasActiveMetaAtPath?: (path: string, aliasPath?: string) => boolean | Promise<boolean>
  sourceAlreadyClaimed?: boolean
  onEntryPersisted?: (entry: RecycleEntry) => void
}

export type SlotMoveResult = {
  entry: RecycleEntry
  moved: boolean
  deferred: boolean
  error?: unknown
}

function pathBlockedByWorktreeList(
  candidatePath: string,
  listing: readonly { path: string }[]
): boolean {
  return listing.some(
    (row) =>
      areWorktreePathsEqual(row.path, candidatePath) ||
      isWorktreePathDescendant(candidatePath, row.path) ||
      isWorktreePathDescendant(row.path, candidatePath)
  )
}

function pathBlockedByActiveJournal(
  directory: string,
  candidatePath: string,
  selfId: string
): boolean {
  return readRecycleEntries(directory).some(
    (row) =>
      row.id !== selfId && row.phase !== 'evicted' && recycleEntryMatchesPath(row, candidatePath)
  )
}

/** Rename a parked idle/retiring checkout into its standardized `reuse-workspace-<N>` slot. Caller MUST hold `withRecycleJournal(directory)`. */
export async function moveRecycleCheckoutToStandardSlotLocked(args: {
  directory: string
  entry: RecycleEntry
  guards?: SlotMoveGuards
}): Promise<SlotMoveResult> {
  const { directory, entry, guards } = args
  const { scope, checkout } = entry
  if (isStandardRecycledSlotName(basename(checkout.path))) {
    return { entry, moved: false, deferred: false }
  }
  const [listing, physicalRoot] = await Promise.all([
    readWorktreeList(scope.repoPath),
    realpath(scope.root).catch(() => undefined)
  ])
  assertWorktreeDoesNotContainRegisteredWorktree(checkout.path, listing)
  const parentDir = dirname(checkout.path)
  if (
    listing.some(
      (row) =>
        areWorktreePathsEqual(parentDir, row.path) || isWorktreePathDescendant(parentDir, row.path)
    )
  ) {
    return {
      entry,
      moved: false,
      deferred: true,
      error: new Error('Recycle slot parent directory sits inside a registered Git worktree.')
    }
  }

  const sourceClaim = openWorktreeCreatePathClaim()
  const targetClaim = openWorktreeCreatePathClaim()
  try {
    if (!guards?.sourceAlreadyClaimed) {
      const sourceAlias = await resolveCreatePathAlias(checkout.path)
      if (!sourceClaim.claim(sourceAlias)) {
        return {
          entry,
          moved: false,
          deferred: true,
          error: new Error(`Source recycle path is currently claimed: ${checkout.path}`)
        }
      }
    }

    let targetPath: string | null = null
    for (let index = 1; index <= MAX_RECYCLED_SLOT_INDEX; index += 1) {
      const candidatePath = join(parentDir, `${RECYCLED_WORKSPACE_SLOT_PREFIX}${index}`)
      if (!isValidSlotMoveTargetPath(scope, checkout.path, candidatePath, physicalRoot)) {
        continue
      }
      const candidateAlias = await resolveCreatePathAlias(candidatePath)
      const isCandidateBlocked = async (): Promise<boolean> =>
        pathBlockedByWorktreeList(candidatePath, listing) ||
        (candidateAlias !== candidatePath && pathBlockedByWorktreeList(candidateAlias, listing)) ||
        pathBlockedByActiveJournal(directory, candidatePath, entry.id) ||
        (candidateAlias !== candidatePath &&
          pathBlockedByActiveJournal(directory, candidateAlias, entry.id)) ||
        Boolean(guards?.isReservedPath?.(candidatePath, candidateAlias)) ||
        Boolean(await guards?.hasActiveMetaAtPath?.(candidatePath, candidateAlias)) ||
        !(await isWorktreePathMissing(candidatePath)) ||
        (candidateAlias !== candidatePath && !(await isWorktreePathMissing(candidateAlias)))
      if (await isCandidateBlocked()) {
        continue
      }
      if (!targetClaim.claim(candidateAlias)) {
        continue
      }
      // Re-verify after acquiring the in-flight claim to close any TOCTOU window.
      if (await isCandidateBlocked()) {
        targetClaim.release()
        continue
      }
      targetPath = candidatePath
      break
    }

    if (!targetPath) {
      return {
        entry,
        moved: false,
        deferred: true,
        error: new Error('Could not find an available recycled workspace slot index.')
      }
    }
    if (await guards?.hasActiveMetaAtPath?.(checkout.path, checkout.physicalPath)) {
      return {
        entry,
        moved: false,
        deferred: true,
        error: new Error(`Source recycle path still has active metadata: ${checkout.path}`)
      }
    }
    await verifyIdleRecycleEntry(entry)
    await guards?.assertUnused?.(checkout.path)

    const migratingEntry: RecycleEntry = {
      ...entry,
      phase: 'migrating',
      slotMoveTargetPath: targetPath,
      checking: undefined,
      interruptedPhase: undefined,
      diagnostic: undefined
    }
    await writeRecycleEntry(directory, migratingEntry)
    guards?.onEntryPersisted?.(migratingEntry)

    const reason = recycleLockReason(entry)
    try {
      await recycleGit(
        scope.repoPath,
        ['worktree', 'move', '-f', '-f', '--', checkout.path, targetPath],
        { timeout: 60_000 }
      )
      const movedCheckout = await repinMovedRecycleCheckout({
        scope,
        previous: checkout,
        targetPath,
        expectedLockReason: reason,
        expectedBaseCommit: entry.baseCommit
      })
      if (await guards?.hasActiveMetaAtPath?.(movedCheckout.path, movedCheckout.physicalPath)) {
        throw new Error(`Moved recycle slot collided with active metadata: ${movedCheckout.path}`)
      }
      const committed = await commitMovedRecycleEntryLocked(
        directory,
        migratingEntry,
        movedCheckout
      )
      guards?.onEntryPersisted?.(committed)
      bumpWorktreeScanGeneration(scope.repoPath)
      return { entry: committed, moved: true, deferred: false }
    } catch (error) {
      const intactAtOld =
        (await isWorktreePathMissing(targetPath)) &&
        (await verifyIdleRecycleEntry(entry).then(
          () => true,
          () => false
        ))
      if (intactAtOld) {
        const restored: RecycleEntry = {
          ...entry,
          phase: 'idle',
          slotMoveTargetPath: undefined,
          checking: undefined
        }
        await writeRecycleEntry(directory, restored)
        guards?.onEntryPersisted?.(restored)
        console.warn('[worktree-recycle] slot rename deferred; original checkout intact', {
          fromPath: checkout.path,
          targetPath,
          error: error instanceof Error ? error.message : String(error)
        })
        return { entry: restored, moved: false, deferred: true, error }
      }
      await quarantineRecycleEntry(directory, migratingEntry, error)
      const quarantined: RecycleEntry = {
        ...migratingEntry,
        phase: 'pending',
        interruptedPhase: 'migrating',
        diagnostic: `migrating: ${error instanceof Error ? error.message : String(error)}`.slice(
          0,
          1600
        )
      }
      guards?.onEntryPersisted?.(quarantined)
      bumpWorktreeScanGeneration(scope.repoPath)
      throw error
    }
  } finally {
    targetClaim.release()
    sourceClaim.release()
  }
}

export {
  normalizeIdleRecycleSlotNames,
  normalizeIdleRecycleSlotNamesLocked,
  type NormalizeIdleSlotsOptions
} from './worktree-recycle-slot-normalize'
