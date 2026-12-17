import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { openDirectory } from '../../../shared/open-directory'
import { toHostFilesystemPath } from '../../filesystem/host-tree-removal'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import { recycleGit } from './worktree-recycle-git'

export {
  appendWorktreeRecycleLog,
  buildParkRecycleLogRecord,
  buildReuseRecycleLogRecord,
  closeWorktreeRecycleLogs,
  EMPTY_WORKTREE_INCLUDE_COPY_METRICS,
  flushWorktreeRecycleLogs,
  formatRecycleBytes,
  getWorktreeRecycleLogFilePath,
  setWorktreeRecycleLogFilePathForTests,
  type WorktreeIncludeCopyMetrics,
  type WorktreeRecycleLogRecord,
  type WorktreeRecycleParkLogRecord,
  type WorktreeRecycleReuseLogRecord
} from './worktree-recycle-log'

const DEFAULT_METRICS_TIMEOUT_MS = 10_000
const DEFAULT_METRICS_MAX_ENTRIES = 300_000
const METRICS_YIELD_INTERVAL = 256

export type RecycleMetricsBudget = {
  readonly deadlineMs: number
  remainingEntries: number
  visited: number
  exhaustedReason?: string
}

export type LogicalByteMeasurement = {
  bytes: number | undefined
  complete: boolean
  reason?: string
}

export type GitCheckoutRewriteMeasurement = {
  rewrittenBytes: number | undefined
  rewrittenFiles: number | undefined
  deletedFiles: number | undefined
  complete: boolean
  reason?: string
}

export function createRecycleMetricsBudget(
  options: { timeoutMs?: number; maxEntries?: number } = {}
): RecycleMetricsBudget {
  return {
    deadlineMs: Date.now() + (options.timeoutMs ?? DEFAULT_METRICS_TIMEOUT_MS),
    remainingEntries: options.maxEntries ?? DEFAULT_METRICS_MAX_ENTRIES,
    visited: 0
  }
}

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

async function consumeBudgetEntry(budget: RecycleMetricsBudget): Promise<boolean> {
  if (budget.exhaustedReason) {
    return false
  }
  if (Date.now() > budget.deadlineMs) {
    budget.exhaustedReason = 'timeout'
    return false
  }
  if (--budget.remainingEntries < 0) {
    budget.exhaustedReason = 'entry-limit'
    return false
  }
  if (++budget.visited % METRICS_YIELD_INTERVAL === 0) {
    await yieldEventLoop()
    if (Date.now() > budget.deadlineMs) {
      budget.exhaustedReason = 'timeout'
      return false
    }
  }
  return true
}

function errorReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function readRootDev(rootPath: string): Promise<bigint | { reason: string }> {
  try {
    return (await lstat(toHostFilesystemPath(rootPath), { bigint: true })).dev
  } catch (error) {
    return { reason: errorReason(error) }
  }
}

async function walkLogicalBytes(
  hostPath: string,
  rootDev: bigint,
  budget: RecycleMetricsBudget
): Promise<LogicalByteMeasurement> {
  if (!(await consumeBudgetEntry(budget))) {
    return { bytes: undefined, complete: false, reason: budget.exhaustedReason }
  }
  let stats: Awaited<ReturnType<typeof lstat>>
  try {
    stats = await lstat(hostPath, { bigint: true })
  } catch (error) {
    return getErrorCode(error) === 'ENOENT'
      ? { bytes: 0, complete: true }
      : { bytes: undefined, complete: false, reason: errorReason(error) }
  }
  if (stats.isSymbolicLink() || stats.dev !== rootDev) {
    return { bytes: 0, complete: true }
  }
  if (stats.isFile()) {
    return { bytes: Number(stats.size), complete: true }
  }
  if (!stats.isDirectory()) {
    return { bytes: 0, complete: true }
  }
  let dir: Awaited<ReturnType<typeof openDirectory>>
  try {
    dir = await openDirectory(hostPath)
  } catch (error) {
    return getErrorCode(error) === 'ENOENT'
      ? { bytes: 0, complete: true }
      : { bytes: undefined, complete: false, reason: errorReason(error) }
  }
  let total = 0
  try {
    for await (const entry of dir) {
      const child = await walkLogicalBytes(join(hostPath, entry.name), rootDev, budget)
      if (!child.complete || child.bytes === undefined) {
        return child
      }
      total += child.bytes
    }
  } catch (error) {
    return { bytes: undefined, complete: false, reason: errorReason(error) }
  }
  return { bytes: total, complete: true }
}

/** Measure logical file bytes (`lstat.size`) for relative paths under `rootPath` sharing a bounded budget. */
export async function measureRelativePathsLogicalBytes(
  rootPath: string,
  relativePaths: readonly string[],
  budget: RecycleMetricsBudget
): Promise<LogicalByteMeasurement> {
  if (relativePaths.length === 0) {
    return { bytes: 0, complete: true }
  }
  const rootDev = await readRootDev(rootPath)
  if (typeof rootDev !== 'bigint') {
    return { bytes: undefined, complete: false, reason: rootDev.reason }
  }
  let total = 0
  const seen = new Set<string>()
  for (const rel of relativePaths) {
    if (seen.has(rel)) {
      continue
    }
    seen.add(rel)
    const measured = await walkLogicalBytes(
      toHostFilesystemPath(join(rootPath, rel)),
      rootDev,
      budget
    )
    if (!measured.complete || measured.bytes === undefined) {
      return measured
    }
    total += measured.bytes
  }
  return { bytes: total, complete: true }
}

async function sumListedFilesLogicalBytes(
  worktreePath: string,
  relPaths: readonly string[],
  budget: RecycleMetricsBudget
): Promise<LogicalByteMeasurement> {
  const rootDev = await readRootDev(worktreePath)
  if (typeof rootDev !== 'bigint') {
    return { bytes: undefined, complete: false, reason: rootDev.reason }
  }
  let total = 0
  for (const rel of relPaths) {
    if (!(await consumeBudgetEntry(budget))) {
      return { bytes: undefined, complete: false, reason: budget.exhaustedReason }
    }
    try {
      const stats = await lstat(toHostFilesystemPath(join(worktreePath, rel)), { bigint: true })
      if (!stats.isSymbolicLink() && stats.isFile() && stats.dev === rootDev) {
        total += Number(stats.size)
      }
    } catch (error) {
      if (getErrorCode(error) === 'ENOENT') {
        continue
      }
      return { bytes: undefined, complete: false, reason: errorReason(error) }
    }
  }
  return { bytes: total, complete: true }
}

/** Measure logical bytes of all Git-tracked files (`git ls-files -z`) without following symlinks. */
export async function measureTrackedFilesLogicalBytes(
  worktreePath: string,
  budget: RecycleMetricsBudget
): Promise<LogicalByteMeasurement> {
  if (Date.now() > budget.deadlineMs) {
    budget.exhaustedReason = 'timeout'
    return { bytes: undefined, complete: false, reason: 'timeout' }
  }
  let stdout: string
  try {
    stdout = (
      await recycleGit(worktreePath, ['ls-files', '-z'], {
        timeout: Math.max(500, budget.deadlineMs - Date.now()),
        maxBuffer: 64 * 1024 * 1024
      })
    ).stdout
  } catch (error) {
    return { bytes: undefined, complete: false, reason: errorReason(error) }
  }
  return sumListedFilesLogicalBytes(worktreePath, stdout.split('\0').filter(Boolean), budget)
}

function failedGitRewrite(reason: string): GitCheckoutRewriteMeasurement {
  return {
    rewrittenBytes: undefined,
    rewrittenFiles: undefined,
    deletedFiles: undefined,
    complete: false,
    reason
  }
}

export async function measureGitCheckoutRewriteLogicalBytes(
  worktreePath: string,
  fromCommit: string,
  toCommit: string,
  budget: RecycleMetricsBudget
): Promise<GitCheckoutRewriteMeasurement> {
  if (fromCommit === toCommit) {
    return { rewrittenBytes: 0, rewrittenFiles: 0, deletedFiles: 0, complete: true }
  }
  if (Date.now() > budget.deadlineMs) {
    budget.exhaustedReason = 'timeout'
    return failedGitRewrite('timeout')
  }
  let stdout: string
  try {
    stdout = (
      await recycleGit(
        worktreePath,
        ['diff', '--name-status', '--no-renames', '-z', fromCommit, toCommit],
        { timeout: Math.max(500, budget.deadlineMs - Date.now()), maxBuffer: 64 * 1024 * 1024 }
      )
    ).stdout
  } catch (error) {
    return failedGitRewrite(errorReason(error))
  }
  const tokens = stdout.split('\0')
  const changedPaths: string[] = []
  let deletedFiles = 0
  for (let index = 0; index + 1 < tokens.length; index += 2) {
    const status = tokens[index]
    const relPath = tokens[index + 1]
    if (!status || !relPath) {
      continue
    }
    if (status === 'D') {
      deletedFiles += 1
    } else {
      changedPaths.push(relPath)
    }
  }
  const measured = await sumListedFilesLogicalBytes(worktreePath, changedPaths, budget)
  return {
    rewrittenBytes: measured.complete ? measured.bytes : undefined,
    rewrittenFiles: changedPaths.length,
    deletedFiles,
    complete: measured.complete,
    ...(measured.reason ? { reason: measured.reason } : {})
  }
}

export async function measureParkedWorkspaceLogicalBytes(args: {
  physicalPath: string
  nonLinkedKeepPaths: readonly string[]
  budget: RecycleMetricsBudget
}): Promise<{
  keptBytes: number | undefined
  trackedBytes: number | undefined
  parkedTotalBytes: number | undefined
  complete: boolean
  reason?: string
}> {
  const kept = await measureRelativePathsLogicalBytes(
    args.physicalPath,
    args.nonLinkedKeepPaths,
    args.budget
  )
  const tracked = await measureTrackedFilesLogicalBytes(args.physicalPath, args.budget)
  const keptBytes = kept.complete ? kept.bytes : undefined
  const trackedBytes = tracked.complete ? tracked.bytes : undefined
  const parkedTotalBytes =
    keptBytes !== undefined && trackedBytes !== undefined ? keptBytes + trackedBytes : undefined
  return {
    keptBytes,
    trackedBytes,
    parkedTotalBytes,
    complete: kept.complete && tracked.complete,
    ...((kept.reason ?? tracked.reason) ? { reason: kept.reason ?? tracked.reason } : {})
  }
}
