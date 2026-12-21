import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  worktreeRecycleSettings,
  type WorktreePoolStatus
} from '../../../shared/worktree/recycle/worktree-recycle-types'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { bumpWorktreeScanGeneration } from '../../git/worktrees/catalog/worktree-scan-cache'
import {
  acquireRecycleLock,
  pinRecycleCheckout,
  readRecycleGitPaths,
  recycleGit,
  recycleLockMatches,
  resolveRecycleCommit,
  verifyExistingRecycleCheckoutAge,
  verifyRecycleCheckout,
  type RecycleCheckout,
  type RecycleScope
} from './worktree-recycle-git'
import {
  assertRecyclePlanUnchanged,
  buildRecyclePlan,
  applyRecyclePlan
} from './worktree-recycle-manifest'
import {
  getRecycleEntry,
  getRecycleEntryById,
  withRecycleJournal,
  writeRecycleEntry,
  type RecycleEntry
} from './worktree-recycle-journal'
import {
  createRecycleMetricsBudget,
  measureRelativePathsLogicalBytes
} from './worktree-recycle-metrics'
import {
  persistOptionalParkedRecycleMetrics,
  quarantineRecycleEntry,
  recordParkedRecycleLog,
  recycleAuditScope,
  recycleLockReason,
  recyclePoolStatus,
  verifyIdleRecycleEntry
} from './worktree-recycle-pool-state'
import { runRecycleRule } from './worktree-recycle-rule'
import { moveRecycleCheckoutToStandardSlotLocked } from './worktree-recycle-slot'
import { normalizeIdleRecycleSlotNamesLocked } from './worktree-recycle-slot-normalize'

export {
  quarantineRecycleEntry,
  recycleAuditScope,
  recycleLockReason,
  recyclePoolStatus,
  selectIdleRecycleEntries,
  verifyIdleRecycleEntry
} from './worktree-recycle-pool-state'

type ParkWorkspaceForRecycleArgs = {
  directory: string
  scope: RecycleScope
  repo: Repo
  path: string
  instanceId: string
  checkoutProof?: { directoryIdentity: string; marker: string }
  orcaCreatedAt?: number
  baseRef: string
  approvedRuleHash?: string
  expectedRuleHash?: string
  authorize: () => Promise<void>
  assertUnused?: (path: string) => Promise<void>
  isReservedPath?: (path: string, aliasPath?: string) => boolean
  hasActiveMetaAtPath?: (path: string, aliasPath?: string) => boolean | Promise<boolean>
  metricsBudgetOptions?: { timeoutMs?: number; maxEntries?: number }
  logFilePath?: string
  authorizeBase?: () => Promise<void>
  assertMountBoundary?: (checkout: RecycleCheckout) => Promise<void>
  authorizeOccupancy?: (
    checkout: RecycleCheckout,
    options?: { mintApproval: boolean }
  ) => Promise<void>
  terminateApprovedOccupancy?: (checkout: RecycleCheckout) => Promise<void>
  onEnterJournal?: () => void
  quiesce: () => Promise<{ finish: (retired: boolean) => Promise<void> }>
  retire: () => Promise<void>
}

export function parkWorkspaceForRecycle(
  args: ParkWorkspaceForRecycleArgs
): Promise<{ clean: string[]; pool: WorktreePoolStatus }> {
  return withRecycleJournal(args.directory, async () => {
    const startedAt = Date.now()
    const { directory, scope, repo } = args
    const settings = worktreeRecycleSettings(repo.worktreeRecycle)
    if (!settings.enabled || settings.idleLimit === 0) {
      throw new Error('Workspace recycling is disabled for this project.')
    }
    const [{ checkout, git }, baseCommit] = await Promise.all([
      pinRecycleCheckout(scope, args.path),
      resolveRecycleCommit(repo.path, args.baseRef)
    ])
    if (git.locked || !git.branch.startsWith('refs/heads/')) {
      throw new Error('Only an unlocked worktree on a local branch can be recycled.')
    }
    if (
      args.checkoutProof &&
      (args.checkoutProof.directoryIdentity !== checkout.identity ||
        args.checkoutProof.marker !== checkout.marker)
    ) {
      throw new Error('The original workspace checkout was replaced.')
    }
    if (!args.checkoutProof && args.orcaCreatedAt !== undefined) {
      await verifyExistingRecycleCheckoutAge(checkout, args.orcaCreatedAt)
    }
    const previous = getRecycleEntry(directory, scope.repoId, checkout.path)
    if (
      previous &&
      previous.phase !== 'evicted' &&
      (previous.phase !== 'active' ||
        previous.nextInstanceId !== args.instanceId ||
        previous.checkout.identity !== checkout.identity)
    ) {
      throw new Error('The recycle journal already binds this directory to a different workspace.')
    }
    const authorizePreOccupancy = args.authorizeBase ?? args.authorize
    const verifyPreOccupancy = async () => {
      await authorizePreOccupancy()
      await verifyRecycleCheckout(scope, checkout)
      await args.assertMountBoundary?.(checkout)
      return readRecycleGitPaths(checkout, baseCommit)
    }
    let initialGitPaths = await verifyPreOccupancy()
    if (args.terminateApprovedOccupancy) {
      await args.terminateApprovedOccupancy(checkout)
      initialGitPaths = await verifyPreOccupancy()
    }
    await args.authorizeOccupancy?.(checkout, { mintApproval: true })
    let entry: RecycleEntry = {
      hostId: 'local',
      scope,
      checkout,
      baseCommit,
      instanceId: args.instanceId,
      branch: git.branch,
      id: previous?.id ?? randomUUID(),
      generation: (previous?.generation ?? 0) + 1,
      keep: [],
      phase: 'checking',
      checking: { head: git.head, previous }
    }
    const save = async (phase: RecycleEntry['phase']): Promise<void> => {
      entry = { ...entry, phase }
      await writeRecycleEntry(directory, entry)
    }
    args.onEnterJournal?.()
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await save('checking')
    const reason = recycleLockReason(entry)
    const verify = async () => {
      await verifyRecycleCheckout(scope, checkout)
      if (!(await recycleLockMatches(checkout, reason))) {
        throw new Error('The recycle Git lock changed.')
      }
    }
    let gate: Awaited<ReturnType<typeof args.quiesce>> | undefined
    let retired = false
    try {
      const manifest = await runRecycleRule({
        repo,
        worktreePath: checkout.path,
        baseRef: args.baseRef,
        baseCommit,
        branch: git.branch.slice('refs/heads/'.length),
        approvedRuleHash: args.approvedRuleHash,
        expectedRuleHash: args.expectedRuleHash,
        profileDirectory: directory
      })
      const auditScope = await recycleAuditScope(repo, checkout.physicalPath)
      const inspect = async (gitPaths?: Awaited<ReturnType<typeof readRecycleGitPaths>>) =>
        buildRecyclePlan(
          auditScope,
          manifest,
          gitPaths ?? (await readRecycleGitPaths(checkout, baseCommit))
        )
      const before = await inspect(initialGitPaths)
      gate = await args.quiesce()
      await authorizePreOccupancy()
      await verifyRecycleCheckout(scope, checkout)
      const current = (await readWorktreeList(scope.repoPath)).find((row) =>
        areWorktreePathsEqual(row.path, checkout.path)
      )
      if (current?.head !== git.head || current.branch !== git.branch || current.locked) {
        throw new Error('The task branch changed while preparing to recycle.')
      }
      // Post-quiesce occupancy check is detection-only and runs only after checkout/branch verification.
      await args.authorizeOccupancy?.(checkout, { mintApproval: false })
      await save('parking')
      await acquireRecycleLock(checkout, reason)
      bumpWorktreeScanGeneration(repo.path)
      await verify()
      await recycleGit(
        checkout.path,
        [
          'checkout',
          '--detach',
          '--no-recurse-submodules',
          '--no-overwrite-ignore',
          baseCommit,
          '--'
        ],
        { timeout: 180_000 }
      )
      await verifyIdleRecycleEntry(entry)
      const clean = await inspect()
      assertRecyclePlanUnchanged(before, clean)
      const metricsBudget = createRecycleMetricsBudget(args.metricsBudgetOptions)
      const cleanedMeasure = await measureRelativePathsLogicalBytes(
        checkout.physicalPath,
        clean.clean.filter((item) => !item.linked).map((item) => item.path),
        metricsBudget
      )
      // Re-verify detached HEAD, directory identity, lock and live occupancy after potentially slow sizing.
      await verifyIdleRecycleEntry(entry)
      await args.assertUnused?.(checkout.path)
      entry = { ...entry, keep: manifest.keep, declared: manifest.declared }
      await save('cleaning')
      await applyRecyclePlan(checkout.physicalPath, clean, async () => {
        await verifyIdleRecycleEntry(entry)
        await args.assertUnused?.(checkout.path)
      })
      await save('retiring')
      await args.retire()
      retired = true
      await verifyIdleRecycleEntry(entry)
      const slotGuards = {
        assertUnused: args.assertUnused,
        isReservedPath: args.isReservedPath,
        hasActiveMetaAtPath: args.hasActiveMetaAtPath
      }
      const slotMove = await moveRecycleCheckoutToStandardSlotLocked({
        directory,
        entry,
        guards: {
          ...slotGuards,
          onEntryPersisted: (persisted) => {
            entry = persisted
          }
        }
      })
      entry = slotMove.entry
      const finalCheckout = entry.checkout
      if (entry.phase !== 'idle') {
        entry = { ...entry, checking: undefined, slotMoveTargetPath: undefined }
        await save('idle')
      }
      // Post-move metrics are optional telemetry; isolate failures so a healthy idle slot is never quarantined.
      const parkStats = await persistOptionalParkedRecycleMetrics({
        directory,
        entry,
        nonLinkedKeepPaths: clean.keep.filter((item) => !item.linked).map((item) => item.path),
        cleanedMeasure,
        budget: metricsBudget
      })
      await normalizeIdleRecycleSlotNamesLocked({
        directory,
        scope,
        excludeId: entry.id,
        guardsForEntry: () => slotGuards
      })
      const paths = clean.clean.map((path) => path.path)
      recordParkedRecycleLog({
        repoId: scope.repoId,
        fromPath: checkout.path,
        toPath: finalCheckout.path,
        renamed: slotMove.moved,
        oldBranch: git.branch,
        oldCommit: git.head,
        baseCommit,
        generation: entry.generation,
        cleanedCount: paths.length,
        keptCount: clean.keep.length,
        parkStats,
        startedAt,
        logFilePath: args.logFilePath
      })
      return { clean: paths, pool: recyclePoolStatus(directory, repo) }
    } catch (error) {
      if (entry.phase === 'checking') {
        await writeRecycleEntry(directory, previous ?? entry, previous === undefined)
      } else {
        const latest = getRecycleEntryById(directory, entry.id) ?? entry
        if (latest.phase !== 'pending') {
          await quarantineRecycleEntry(directory, latest, error)
        }
      }
      throw error
    } finally {
      await gate?.finish(retired)
      bumpWorktreeScanGeneration(repo.path)
    }
  })
}
