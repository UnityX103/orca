import { basename } from 'node:path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { isWorktreePathReserved } from '../creation/reserved-worktree-path'
import { getLocalProjectWorktreeGitOptions } from '../execution-host/project-runtime-git-options'
import type { RecycleScope } from './worktree-recycle-git'
import { hasLocalWorktreeMetaAtPathAsync } from './worktree-recycle-instance'
import {
  nativeRecycleHostGate,
  nativeWorktreeRecycleHostStatus
} from './worktree-recycle-host-setting'
import {
  entryScopeKey,
  readRecycleEntries,
  withRecycleJournal,
  type RecycleEntry
} from './worktree-recycle-journal'
import { assertHostRecyclePathUnused } from './worktree-recycle-occupancy'
import {
  isStandardRecycledSlotName,
  moveRecycleCheckoutToStandardSlotLocked,
  type SlotMoveGuards
} from './worktree-recycle-slot'

export type NormalizeIdleSlotsOptions = {
  directory: string
  scope?: RecycleScope
  repoId?: string
  excludeId?: string
  canNormalizeEntry?: (entry: RecycleEntry) => boolean
  guardsForEntry?: (entry: RecycleEntry) => SlotMoveGuards
}

/** Normalize legacy non-standard idle entries in place. Caller MUST hold `withRecycleJournal(directory)`. */
export async function normalizeIdleRecycleSlotNamesLocked(
  options: NormalizeIdleSlotsOptions
): Promise<{ deferredIds: Set<string>; movedCount: number }> {
  const { directory, scope, repoId, excludeId, canNormalizeEntry, guardsForEntry } = options
  const scopeKey = scope ? entryScopeKey(scope) : undefined
  const candidates = readRecycleEntries(directory).filter((entry) => {
    if (entry.phase !== 'idle') {
      return false
    }
    if (excludeId && entry.id === excludeId) {
      return false
    }
    if (scopeKey && entryScopeKey(entry.scope) !== scopeKey) {
      return false
    }
    if (repoId && entry.scope.repoId !== repoId) {
      return false
    }
    if (isStandardRecycledSlotName(basename(entry.checkout.path))) {
      return false
    }
    return !canNormalizeEntry || canNormalizeEntry(entry)
  })

  const deferredIds = new Set<string>()
  let movedCount = 0
  for (const entry of candidates) {
    try {
      const result = await moveRecycleCheckoutToStandardSlotLocked({
        directory,
        entry,
        guards: guardsForEntry?.(entry)
      })
      if (result.moved) {
        movedCount += 1
      } else if (result.deferred) {
        deferredIds.add(entry.id)
      }
    } catch (error) {
      deferredIds.add(entry.id)
      console.warn('[worktree-recycle] legacy slot normalization quarantined or failed', {
        id: entry.id,
        path: entry.checkout.path,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }
  return { deferredIds, movedCount }
}

/** Acquire the recycle journal lock and normalize legacy idle entries into `reuse-workspace-<N>` slots. */
export function normalizeIdleRecycleSlotNames(
  options: NormalizeIdleSlotsOptions
): Promise<{ deferredIds: Set<string>; movedCount: number }> {
  return withRecycleJournal(options.directory, () => normalizeIdleRecycleSlotNamesLocked(options))
}

export async function normalizeHostIdleRecycleSlots(
  store: RuntimeStore,
  repoId?: string
): Promise<void> {
  const directory = store.getProfileStorageDirectory?.()
  if (!directory) {
    return
  }
  const settings = store.getSettings()
  if (nativeWorktreeRecycleHostStatus(settings).gate !== 'enabled') {
    return
  }
  const findEligibleRepo = (targetRepoId: string): Repo | undefined => {
    const matches = store
      .getRepos()
      .filter(
        (repo) =>
          repo.id === targetRepoId && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
      )
    if (matches.length !== 1) {
      return undefined
    }
    const repo = matches[0]
    const options = getLocalProjectWorktreeGitOptions(store, repo)
    return nativeRecycleHostGate(repo, options, settings) === 'enabled' ? repo : undefined
  }
  await normalizeIdleRecycleSlotNames({
    directory,
    repoId,
    canNormalizeEntry: (entry) => {
      const repo = findEligibleRepo(entry.scope.repoId)
      return Boolean(repo && areWorktreePathsEqual(repo.path, entry.scope.repoPath))
    },
    guardsForEntry: (entry) => {
      const repo = findEligibleRepo(entry.scope.repoId)
      return {
        assertUnused: assertHostRecyclePathUnused,
        isReservedPath: (candidatePath, aliasPath) =>
          repo
            ? isWorktreePathReserved(store, repo, candidatePath) ||
              Boolean(aliasPath && isWorktreePathReserved(store, repo, aliasPath))
            : true,
        hasActiveMetaAtPath: (candidatePath, aliasPath) =>
          hasLocalWorktreeMetaAtPathAsync(store, candidatePath, aliasPath)
      }
    }
  })
}
