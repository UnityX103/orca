import { randomUUID } from 'node:crypto'
import { basename, dirname } from 'node:path'
import {
  areWorktreePathsEqual,
  canonicalWorktreePath
} from '../../git/worktrees/catalog/worktree-path-comparison'
import { containsPath, getPathOps } from '../removal/worktree-removal-home-guard'
import type { RecycleCheckout, RecycleScope } from './worktree-recycle-git'
import { updateRecycleEntries, type RecycleEntry } from './worktree-recycle-journal'

export const RECYCLED_WORKSPACE_SLOT_PREFIX = 'reuse-workspace-'
export const MAX_RECYCLED_SLOT_INDEX = 10_000

const STANDARD_RECYCLED_SLOT_PATTERN = /^reuse-workspace-([1-9]\d*)$/

export function isStandardRecycledSlotName(name: string): boolean {
  return STANDARD_RECYCLED_SLOT_PATTERN.test(name)
}

export function parseRecycledSlotIndex(name: string): number | null {
  const match = STANDARD_RECYCLED_SLOT_PATTERN.exec(name)
  if (!match) {
    return null
  }
  const value = Number(match[1])
  return Number.isSafeInteger(value) && value >= 1 ? value : null
}

export function isValidSlotMoveTargetPath(
  scope: RecycleScope,
  oldPath: string,
  targetPath: string,
  physicalRoot?: string
): boolean {
  const leaf = basename(targetPath)
  if (!isStandardRecycledSlotName(leaf)) {
    return false
  }
  if (!areWorktreePathsEqual(dirname(oldPath), dirname(targetPath))) {
    return false
  }
  const paths = getPathOps(scope.root, targetPath)
  const listedRoot = containsPath(scope.root, targetPath, paths)
    ? scope.root
    : (physicalRoot ?? scope.root)
  const rootOps = getPathOps(listedRoot, targetPath)
  return (
    containsPath(listedRoot, targetPath, rootOps) && !areWorktreePathsEqual(listedRoot, targetPath)
  )
}

/** Atomically record a completed slot move, keeping old-path evicted protection and clearing stale same-repo evicted rows at the target. */
export async function commitMovedRecycleEntryLocked(
  directory: string,
  entry: RecycleEntry,
  movedCheckout: RecycleCheckout
): Promise<RecycleEntry> {
  const previousCheckout = entry.checkout
  const nextEntry: RecycleEntry = {
    ...entry,
    checkout: movedCheckout,
    phase: 'idle',
    slotMoveTargetPath: undefined,
    checking: undefined,
    interruptedPhase: undefined,
    diagnostic: undefined
  }
  const targetKey = canonicalWorktreePath(movedCheckout.path).normalize('NFC')
  const oldKey = canonicalWorktreePath(previousCheckout.path).normalize('NFC')
  await updateRecycleEntries(directory, (existing) => {
    const filtered = existing.filter((row) => {
      if (row.id === entry.id) {
        return false
      }
      // Clear stale same-repo evicted rows at the destination so they cannot shadow the live slot.
      if (
        row.scope.repoId === entry.scope.repoId &&
        row.phase === 'evicted' &&
        canonicalWorktreePath(row.checkout.path).normalize('NFC') === targetKey
      ) {
        return false
      }
      return true
    })
    const hasOldEvicted = filtered.some(
      (row) =>
        row.scope.repoId === entry.scope.repoId &&
        row.phase === 'evicted' &&
        canonicalWorktreePath(row.checkout.path).normalize('NFC') === oldKey
    )
    const oldTombstone: RecycleEntry[] =
      !hasOldEvicted && oldKey !== targetKey
        ? [
            {
              ...entry,
              id: randomUUID(),
              checkout: previousCheckout,
              phase: 'evicted',
              slotMoveTargetPath: undefined,
              checking: undefined,
              interruptedPhase: undefined,
              diagnostic: undefined
            }
          ]
        : []
    return [...filtered, ...oldTombstone, nextEntry]
  })
  return nextEntry
}
