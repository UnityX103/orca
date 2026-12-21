import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type { Repo } from '../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { worktreeRecycleSettings } from '../../../shared/worktree/recycle/worktree-recycle-types'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { bumpWorktreeScanGeneration } from '../../git/worktrees/catalog/worktree-scan-cache'
import {
  recycleGit,
  readRecycleGitPaths,
  resolveRecycleCommit,
  releaseRecycleLock,
  verifyRecycleCheckout,
  recycleLockMatches,
  type RecycleScope
} from './worktree-recycle-git'
import { buildRecyclePlan } from './worktree-recycle-manifest'
import {
  withRecycleJournal,
  writeRecycleEntry,
  type RecycleEntry
} from './worktree-recycle-journal'
import {
  appendWorktreeRecycleLog,
  buildReuseRecycleLogRecord,
  createRecycleMetricsBudget,
  measureGitCheckoutRewriteLogicalBytes,
  type WorktreeIncludeCopyMetrics
} from './worktree-recycle-metrics'
import {
  quarantineRecycleEntry,
  recycleAuditScope,
  recycleLockReason,
  selectIdleRecycleEntries,
  verifyIdleRecycleEntry
} from './worktree-recycle-pool'
import {
  EMPTY_REUSE_CHECKOUT_METRICS,
  resolveReuseBaselineMetrics,
  type ReuseCheckoutMetrics
} from './worktree-recycle-pool-state'
import { isStandardRecycledSlotName } from './worktree-recycle-slot'
import { normalizeIdleRecycleSlotNamesLocked } from './worktree-recycle-slot-normalize'

export type RecycledCheckoutClaim = {
  path: string
  instanceId: string
  checkout: () => Promise<GitWorktreeInfo>
  publish: (flushMetadata: () => Promise<void>) => Promise<void>
  recordReuseLog: (includeMetrics?: WorktreeIncludeCopyMetrics) => void
  finish: () => Promise<void>
}

export function reserveRecycledCheckout(args: {
  directory: string
  scope: RecycleScope
  repo: Repo
  branch: string
  baseRef: string
  canClaim: (path: string, physicalPath: string) => boolean
  releasePath?: () => void
  assertUnused: (path: string) => Promise<void>
  isReservedPath?: (path: string, aliasPath?: string) => boolean
  hasActiveMetaAtPath?: (path: string, aliasPath?: string) => boolean | Promise<boolean>
  metricsBudgetOptions?: { timeoutMs?: number; maxEntries?: number }
  logFilePath?: string
}): Promise<RecycledCheckoutClaim | undefined> {
  return withRecycleJournal(args.directory, async () => {
    const settings = worktreeRecycleSettings(args.repo.worktreeRecycle)
    if (!settings.enabled || settings.idleLimit === 0) {
      return
    }
    if (selectIdleRecycleEntries(args.directory, args.scope).length === 0) {
      return
    }
    const { deferredIds } = await normalizeIdleRecycleSlotNamesLocked({
      directory: args.directory,
      scope: args.scope,
      guardsForEntry: () => ({
        assertUnused: args.assertUnused,
        isReservedPath: args.isReservedPath,
        hasActiveMetaAtPath: args.hasActiveMetaAtPath
      })
    })
    const entries = selectIdleRecycleEntries(args.directory, args.scope)
    if (entries.length === 0) {
      return
    }
    const commit = await resolveRecycleCommit(args.scope.repoPath, args.baseRef)
    for (const entry of entries) {
      if (deferredIds.has(entry.id) || !isStandardRecycledSlotName(basename(entry.checkout.path))) {
        continue
      }
      if (!args.canClaim(entry.checkout.path, entry.checkout.physicalPath)) {
        continue
      }
      let reserved = false
      try {
        if (
          args.isReservedPath?.(entry.checkout.path, entry.checkout.physicalPath) ||
          (await args.hasActiveMetaAtPath?.(entry.checkout.path, entry.checkout.physicalPath))
        ) {
          continue
        }
        try {
          await verifyIdleRecycleEntry(entry)
        } catch (error) {
          await quarantineRecycleEntry(args.directory, entry, error)
          continue
        }
        let nonLinkedKeepPaths: string[]
        try {
          await args.assertUnused(entry.checkout.path)
          const plan = await buildRecyclePlan(
            await recycleAuditScope(args.repo, entry.checkout.physicalPath),
            { keep: entry.keep, clean: [], declared: entry.declared },
            await readRecycleGitPaths(entry.checkout, commit)
          )
          nonLinkedKeepPaths = plan.keep.filter((item) => !item.linked).map((item) => item.path)
        } catch {
          // A busy directory or an incompatible base can be retried by a later create.
          continue
        }
        const claim = await createClaim({
          directory: args.directory,
          original: entry,
          branch: args.branch,
          commit,
          assertUnused: args.assertUnused,
          nonLinkedKeepPaths,
          metricsBudgetOptions: args.metricsBudgetOptions,
          logFilePath: args.logFilePath
        })
        reserved = true
        return claim
      } finally {
        if (!reserved) {
          args.releasePath?.()
        }
      }
    }
    return undefined
  })
}

async function createClaim(args: {
  directory: string
  original: RecycleEntry
  branch: string
  commit: string
  assertUnused: (path: string) => Promise<void>
  nonLinkedKeepPaths: string[]
  metricsBudgetOptions?: { timeoutMs?: number; maxEntries?: number }
  logFilePath?: string
}): Promise<RecycledCheckoutClaim> {
  const { directory, original, branch, commit, assertUnused, nonLinkedKeepPaths } = args
  const startedAt = Date.now()
  const { scope, checkout } = original
  const reason = recycleLockReason(original)
  const instanceId = randomUUID()
  let entry: RecycleEntry = {
    ...original,
    nextInstanceId: instanceId,
    nextBranch: branch,
    nextBaseCommit: commit,
    phase: 'reserved'
  }
  await writeRecycleEntry(directory, entry)
  const save = async (phase: RecycleEntry['phase']): Promise<void> => {
    const update = { ...entry, phase }
    await writeRecycleEntry(directory, update)
    entry = update
  }
  const verify = async (): Promise<GitWorktreeInfo> => {
    await verifyRecycleCheckout(scope, checkout)
    const row = (await readWorktreeList(scope.repoPath)).find((git) =>
      areWorktreePathsEqual(git.path, checkout.path)
    )
    if (
      !row ||
      row.branch !== `refs/heads/${branch}` ||
      row.head !== commit ||
      row.lockReason !== reason ||
      !(await recycleLockMatches(checkout, reason))
    ) {
      throw new Error(`The reserved checkout changed: ${checkout.path}`)
    }
    return row
  }

  let checkoutMetrics: ReuseCheckoutMetrics = EMPTY_REUSE_CHECKOUT_METRICS
  let reuseLogRecorded = false

  const emitReuseLog = (includeMetrics?: WorktreeIncludeCopyMetrics): void => {
    if (reuseLogRecorded || entry.phase !== 'active') {
      return
    }
    reuseLogRecorded = true
    appendWorktreeRecycleLog(
      buildReuseRecycleLogRecord({
        repoId: scope.repoId,
        slotPath: checkout.path,
        slotName: basename(checkout.path),
        generation: entry.generation,
        previousBranch: original.branch,
        newBranch: `refs/heads/${branch}`,
        fromCommit: original.baseCommit,
        toCommit: commit,
        ...checkoutMetrics,
        includeMetrics,
        durationMs: Math.max(0, Date.now() - startedAt)
      }),
      { logFilePath: args.logFilePath }
    )
  }

  return {
    path: checkout.path,
    instanceId,
    checkout: () =>
      withRecycleJournal(directory, async () => {
        if (entry.phase !== 'reserved') {
          throw new Error('This recycle reservation has already been used.')
        }
        const metricsBudget = createRecycleMetricsBudget(args.metricsBudgetOptions)
        await verifyIdleRecycleEntry(original)
        await assertUnused(checkout.path)
        const baseline = await resolveReuseBaselineMetrics({
          original,
          nonLinkedKeepPaths,
          budget: metricsBudget,
          assertUnused
        })
        await save('claiming')
        await recycleGit(
          checkout.path,
          [
            'checkout',
            '--no-recurse-submodules',
            '--no-overwrite-ignore',
            '-b',
            branch,
            commit,
            '--'
          ],
          { timeout: 180_000 }
        )
        const checkedOut = await verify()
        const rewrite = await measureGitCheckoutRewriteLogicalBytes(
          checkout.physicalPath,
          original.baseCommit,
          commit,
          metricsBudget
        )
        checkoutMetrics = {
          parkedTotalBytes: baseline.parkedTotalBytes,
          keptBytes: baseline.keptBytes,
          gitCheckoutRewrittenBytes: rewrite.complete ? rewrite.rewrittenBytes : undefined,
          gitCheckoutRewrittenFiles: rewrite.rewrittenFiles,
          gitCheckoutDeletedFiles: rewrite.deletedFiles,
          checkoutMetricsComplete: baseline.complete && rewrite.complete,
          checkoutMetricsReason: baseline.reason ?? rewrite.reason
        }
        return { ...checkedOut, locked: false, lockReason: undefined }
      }),
    publish: (flushMetadata) =>
      withRecycleJournal(directory, async () => {
        if (entry.phase !== 'claiming') {
          throw new Error('The recycle reservation has no checked-out branch to publish.')
        }
        await verify()
        await save('publishing')
        await flushMetadata()
        await releaseRecycleLock(checkout, reason)
        await save('active')
        bumpWorktreeScanGeneration(scope.repoPath)
      }),
    recordReuseLog: (includeMetrics) => {
      emitReuseLog(includeMetrics)
    },
    finish: () =>
      withRecycleJournal(directory, async () => {
        if (entry.phase === 'reserved') {
          await writeRecycleEntry(directory, original)
        } else if (entry.phase === 'active') {
          emitReuseLog()
        } else {
          await quarantineRecycleEntry(
            directory,
            entry,
            new Error('Creation stopped before publishing the new workspace.')
          )
        }
        bumpWorktreeScanGeneration(scope.repoPath)
      })
  }
}
