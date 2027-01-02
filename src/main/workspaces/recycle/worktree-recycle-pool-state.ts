import { basename } from 'node:path'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  WORKTREE_RECYCLE_LOCK_PREFIX,
  worktreeRecycleSettings,
  type WorktreePoolStatus
} from '../../../shared/worktree/recycle/worktree-recycle-types'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { getWorktreeSharedLinkPathsAsync } from '../../git/worktrees/content-paths/worktree-shared-directories'
import {
  recycleLockMatches,
  verifyRecycleCheckout,
  type RecycleScope
} from './worktree-recycle-git'
import {
  entryScopeKey,
  readRecycleEntries,
  writeRecycleEntry,
  type RecycleEntry
} from './worktree-recycle-journal'
import {
  appendWorktreeRecycleLog,
  buildParkRecycleLogRecord,
  measureParkedWorkspaceLogicalBytes,
  type LogicalByteMeasurement,
  type RecycleMetricsBudget,
  type buildReuseRecycleLogRecord
} from './worktree-recycle-metrics'

export type ReuseCheckoutMetrics = Pick<
  Parameters<typeof buildReuseRecycleLogRecord>[0],
  | 'parkedTotalBytes'
  | 'keptBytes'
  | 'gitCheckoutRewrittenBytes'
  | 'gitCheckoutRewrittenFiles'
  | 'gitCheckoutDeletedFiles'
  | 'checkoutMetricsComplete'
  | 'checkoutMetricsReason'
>

export const EMPTY_REUSE_CHECKOUT_METRICS: ReuseCheckoutMetrics = {
  parkedTotalBytes: undefined,
  keptBytes: undefined,
  gitCheckoutRewrittenBytes: undefined,
  gitCheckoutRewrittenFiles: undefined,
  gitCheckoutDeletedFiles: undefined,
  checkoutMetricsComplete: false
}

export async function buildParkedRecycleMetrics(args: {
  physicalPath: string
  nonLinkedKeepPaths: readonly string[]
  cleanedMeasure: LogicalByteMeasurement
  budget: RecycleMetricsBudget
}): Promise<{
  metrics: NonNullable<RecycleEntry['metrics']>
  cleanedBytes: number | undefined
  keptBytes: number | undefined
  trackedBytes: number | undefined
  parkedTotalBytes: number | undefined
  metricsComplete: boolean
  metricsReason: string | undefined
}> {
  const parked = await measureParkedWorkspaceLogicalBytes({
    physicalPath: args.physicalPath,
    nonLinkedKeepPaths: args.nonLinkedKeepPaths,
    budget: args.budget
  })
  const cleanedBytes = args.cleanedMeasure.complete ? args.cleanedMeasure.bytes : undefined
  const metricsComplete = args.cleanedMeasure.complete && parked.complete
  return {
    metrics: {
      ...(parked.parkedTotalBytes !== undefined
        ? { parkedTotalBytes: parked.parkedTotalBytes }
        : {}),
      ...(parked.keptBytes !== undefined ? { keptBytes: parked.keptBytes } : {}),
      ...(cleanedBytes !== undefined ? { cleanedBytes } : {}),
      ...(parked.trackedBytes !== undefined ? { trackedBytes: parked.trackedBytes } : {}),
      complete: metricsComplete
    },
    cleanedBytes,
    keptBytes: parked.keptBytes,
    trackedBytes: parked.trackedBytes,
    parkedTotalBytes: parked.parkedTotalBytes,
    metricsComplete,
    metricsReason: args.cleanedMeasure.reason ?? parked.reason
  }
}

export function recycleLockReason(entry: RecycleEntry): string {
  return `${WORKTREE_RECYCLE_LOCK_PREFIX}${entry.id}:${entry.generation}`
}

export function selectIdleRecycleEntries(directory: string, scope: RecycleScope): RecycleEntry[] {
  return readRecycleEntries(directory).filter(
    (entry) => entry.phase === 'idle' && entryScopeKey(entry.scope) === entryScopeKey(scope)
  )
}

export function recyclePoolStatus(
  directory: string | undefined,
  repo: Pick<Repo, 'id' | 'worktreeRecycle'> & { path?: string }
): WorktreePoolStatus {
  const settings = worktreeRecycleSettings(repo.worktreeRecycle)
  const rows = (directory ? readRecycleEntries(directory) : []).filter(
    (row) =>
      row.scope.repoId === repo.id &&
      (repo.path === undefined || areWorktreePathsEqual(row.scope.repoPath, repo.path)) &&
      row.phase !== 'active' &&
      row.phase !== 'evicted'
  )
  const idle = rows
    .filter((row) => row.phase === 'idle')
    .toSorted(
      (left, right) =>
        (settings.cleanupOrder === 'newest' ? -1 : 1) *
        (left.checkout.createdAt - right.checkout.createdAt || left.id.localeCompare(right.id))
    )
  const excess =
    settings.enabled && settings.idleLimit > 0 ? Math.max(0, idle.length - settings.idleLimit) : 0
  return {
    poolKey: 'local',
    enabled: settings.enabled && settings.idleLimit > 0,
    limit: settings.idleLimit,
    excess,
    directories: [...idle, ...rows.filter((row) => row.phase !== 'idle')].map((row) => ({
      poolKey: 'local',
      id: row.id,
      generation: row.generation,
      path: row.checkout.path,
      root: row.scope.root,
      createdAt: row.checkout.createdAt,
      branch: row.branch,
      baseCommit: row.baseCommit,
      state: row.phase === 'idle' ? 'idle' : 'pending',
      ...(row.phase === 'idle'
        ? {}
        : {
            diagnostic: row.diagnostic ?? `Incomplete Git recycle transaction (${row.phase}).`
          })
    })),
    suggested: idle.slice(0, excess).map(({ id, generation }) => ({
      poolKey: 'local',
      id,
      generation
    }))
  }
}

export async function verifyIdleRecycleEntry(entry: RecycleEntry): Promise<void> {
  const { scope, checkout } = entry
  await verifyRecycleCheckout(scope, checkout)
  const worktrees = await readWorktreeList(scope.repoPath)
  const registered = worktrees.find((worktree) =>
    areWorktreePathsEqual(worktree.path, checkout.path)
  )
  if (
    !registered ||
    registered.branch ||
    registered.head !== entry.baseCommit ||
    registered.lockReason !== recycleLockReason(entry) ||
    !(await recycleLockMatches(checkout, recycleLockReason(entry)))
  ) {
    throw new Error(`The parked checkout or Git lock changed: ${checkout.path}`)
  }
}

export async function quarantineRecycleEntry(
  directory: string,
  entry: RecycleEntry,
  error: unknown
): Promise<void> {
  const detail = error instanceof Error ? error.message : String(error)
  const diagnostic = `${entry.phase}: ${detail}`.slice(0, 1600)
  await writeRecycleEntry(directory, {
    ...entry,
    phase: 'pending',
    interruptedPhase: entry.interruptedPhase ?? entry.phase,
    diagnostic
  })
}

export async function persistOptionalParkedRecycleMetrics(args: {
  directory: string
  entry: RecycleEntry
  nonLinkedKeepPaths: readonly string[]
  cleanedMeasure: LogicalByteMeasurement
  budget: RecycleMetricsBudget
}): Promise<Awaited<ReturnType<typeof buildParkedRecycleMetrics>>> {
  try {
    const parkStats = await buildParkedRecycleMetrics({
      physicalPath: args.entry.checkout.physicalPath,
      nonLinkedKeepPaths: args.nonLinkedKeepPaths,
      cleanedMeasure: args.cleanedMeasure,
      budget: args.budget
    })
    await writeRecycleEntry(args.directory, { ...args.entry, metrics: parkStats.metrics })
    return parkStats
  } catch (metricsError) {
    const reason = metricsError instanceof Error ? metricsError.message : String(metricsError)
    console.warn('[worktree-recycle] Optional park metrics failed; keeping idle slot', reason)
    return {
      metrics: { complete: false },
      cleanedBytes: args.cleanedMeasure.complete ? args.cleanedMeasure.bytes : undefined,
      keptBytes: undefined,
      trackedBytes: undefined,
      parkedTotalBytes: undefined,
      metricsComplete: false,
      metricsReason: args.cleanedMeasure.reason ?? reason
    }
  }
}

export async function resolveReuseBaselineMetrics(args: {
  original: RecycleEntry
  nonLinkedKeepPaths: readonly string[]
  budget: RecycleMetricsBudget
  assertUnused: (path: string) => Promise<void>
}): Promise<{
  parkedTotalBytes: number | undefined
  keptBytes: number | undefined
  complete: boolean
  reason?: string
}> {
  const cached = args.original.metrics
  if (
    cached?.complete === true &&
    cached.parkedTotalBytes !== undefined &&
    cached.keptBytes !== undefined
  ) {
    return {
      parkedTotalBytes: cached.parkedTotalBytes,
      keptBytes: cached.keptBytes,
      complete: true
    }
  }
  const measured = await measureParkedWorkspaceLogicalBytes({
    physicalPath: args.original.checkout.physicalPath,
    nonLinkedKeepPaths: args.nonLinkedKeepPaths,
    budget: args.budget
  })
  await verifyIdleRecycleEntry(args.original)
  await args.assertUnused(args.original.checkout.path)
  return {
    parkedTotalBytes: measured.parkedTotalBytes,
    keptBytes: measured.keptBytes,
    complete: measured.complete,
    reason: measured.reason
  }
}

export async function recycleAuditScope(repo: Repo, physicalPath: string) {
  return {
    repoPath: repo.path,
    worktreePath: physicalPath,
    managedLinks: await getWorktreeSharedLinkPathsAsync(repo)
  }
}

export function recordParkedRecycleLog(args: {
  repoId: string
  fromPath: string
  toPath: string
  renamed: boolean
  oldBranch: string
  oldCommit: string
  baseCommit: string
  generation: number
  cleanedCount: number
  keptCount: number
  parkStats: Awaited<ReturnType<typeof persistOptionalParkedRecycleMetrics>>
  startedAt: number
  logFilePath?: string
}): void {
  appendWorktreeRecycleLog(
    buildParkRecycleLogRecord({
      repoId: args.repoId,
      fromPath: args.fromPath,
      toPath: args.toPath,
      renamed: args.renamed,
      slotName: basename(args.toPath),
      oldBranch: args.oldBranch,
      oldCommit: args.oldCommit,
      baseCommit: args.baseCommit,
      generation: args.generation,
      cleanedCount: args.cleanedCount,
      keptCount: args.keptCount,
      cleanedBytes: args.parkStats.cleanedBytes,
      keptBytes: args.parkStats.keptBytes,
      trackedBytes: args.parkStats.trackedBytes,
      parkedTotalBytes: args.parkStats.parkedTotalBytes,
      metricsComplete: args.parkStats.metricsComplete,
      metricsReason: args.parkStats.metricsReason,
      durationMs: Math.max(0, Date.now() - args.startedAt)
    }),
    { logFilePath: args.logFilePath }
  )
}
