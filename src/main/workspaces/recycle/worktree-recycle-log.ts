import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  createBoundedLogFileWriter,
  type BoundedLogFileWriter
} from '../../observability/bounded-log-file-writer'
import { getLogsDirectory } from '../../observability/logs-directory'

const RECYCLE_LOG_MAX_BYTES = 5 * 1024 * 1024
const RECYCLE_LOG_MAX_FILES = 5
const RECYCLE_LOG_BATCH_WINDOW_MS = 100
const RECYCLE_LOG_FILENAME = 'worktree-recycle.log'

export type WorktreeIncludeCopyMetrics = {
  clonedBytes: number
  clonedCount: number
  copiedBytes: number
  copiedCount: number
  fallbackCopiedBytes: number
  fallbackCopiedCount: number
  skippedCount: number
  failedCount: number
}

export const EMPTY_WORKTREE_INCLUDE_COPY_METRICS: WorktreeIncludeCopyMetrics = {
  clonedBytes: 0,
  clonedCount: 0,
  copiedBytes: 0,
  copiedCount: 0,
  fallbackCopiedBytes: 0,
  fallbackCopiedCount: 0,
  skippedCount: 0,
  failedCount: 0
}

export type WorktreeRecycleParkLogRecord = {
  timestamp: string
  event: 'park'
  repoId: string
  fromPath: string
  toPath: string
  renamed: boolean
  slotName: string
  oldBranch: string
  oldCommit: string
  baseCommit: string
  generation: number
  cleanedCount: number
  keptCount: number
  cleanedBytes: number | undefined
  keptBytes: number | undefined
  trackedBytes: number | undefined
  parkedTotalBytes: number | undefined
  estimatedFutureReuseSavedBytes: number | undefined
  cleanedFormatted: string
  keptFormatted: string
  trackedFormatted: string
  parkedTotalFormatted: string
  estimatedFutureReuseSavedFormatted: string
  metricsComplete: boolean
  metricsReason?: string
  durationMs: number
}

export type WorktreeRecycleReuseLogRecord = {
  timestamp: string
  event: 'reuse'
  repoId: string
  slotPath: string
  slotName: string
  generation: number
  previousBranch: string
  newBranch: string
  fromCommit: string
  toCommit: string
  parkedTotalBytes: number | undefined
  keptBytes: number | undefined
  unchangedTrackedBytes: number | undefined
  savedBytes: number | undefined
  gitCheckoutRewrittenBytes: number | undefined
  gitCheckoutRewrittenFiles: number | undefined
  gitCheckoutDeletedFiles: number | undefined
  gitCheckoutRewrittenEstimated: true
  includeCopiedBytes: number | undefined
  includeClonedBytes: number | undefined
  includeFallbackCopiedBytes: number | undefined
  includeSkippedCount: number | undefined
  includeFailedCount: number | undefined
  totalRewrittenBytes: number | undefined
  parkedTotalFormatted: string
  keptFormatted: string
  unchangedTrackedFormatted: string
  savedFormatted: string
  gitCheckoutRewrittenFormatted: string
  includeCopiedFormatted: string
  includeClonedFormatted: string
  totalRewrittenFormatted: string
  metricsComplete: boolean
  metricsReason?: string
  durationMs: number
}

export type WorktreeRecycleLogRecord = WorktreeRecycleParkLogRecord | WorktreeRecycleReuseLogRecord

export function formatRecycleBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return 'unknown'
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`
  }
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  return `${value.toFixed(2)} ${units[unitIndex]}`
}

export function buildParkRecycleLogRecord(input: {
  repoId: string
  fromPath: string
  toPath: string
  renamed: boolean
  slotName: string
  oldBranch: string
  oldCommit: string
  baseCommit: string
  generation: number
  cleanedCount: number
  keptCount: number
  cleanedBytes: number | undefined
  keptBytes: number | undefined
  trackedBytes: number | undefined
  parkedTotalBytes: number | undefined
  metricsComplete: boolean
  metricsReason?: string
  durationMs: number
}): WorktreeRecycleParkLogRecord {
  return {
    timestamp: new Date().toISOString(),
    event: 'park',
    ...input,
    estimatedFutureReuseSavedBytes: input.parkedTotalBytes,
    cleanedFormatted: formatRecycleBytes(input.cleanedBytes),
    keptFormatted: formatRecycleBytes(input.keptBytes),
    trackedFormatted: formatRecycleBytes(input.trackedBytes),
    parkedTotalFormatted: formatRecycleBytes(input.parkedTotalBytes),
    estimatedFutureReuseSavedFormatted: formatRecycleBytes(input.parkedTotalBytes),
    ...(input.metricsReason ? { metricsReason: input.metricsReason } : {})
  }
}

export function buildReuseRecycleLogRecord(input: {
  repoId: string
  slotPath: string
  slotName: string
  generation: number
  previousBranch: string
  newBranch: string
  fromCommit: string
  toCommit: string
  parkedTotalBytes: number | undefined
  keptBytes: number | undefined
  gitCheckoutRewrittenBytes: number | undefined
  gitCheckoutRewrittenFiles: number | undefined
  gitCheckoutDeletedFiles: number | undefined
  checkoutMetricsComplete: boolean
  checkoutMetricsReason?: string
  includeMetrics?: WorktreeIncludeCopyMetrics
  durationMs: number
}): WorktreeRecycleReuseLogRecord {
  const inc = input.includeMetrics
  const savedBytes =
    input.parkedTotalBytes !== undefined && input.gitCheckoutRewrittenBytes !== undefined
      ? Math.max(0, input.parkedTotalBytes - input.gitCheckoutRewrittenBytes)
      : undefined
  const unchangedTrackedBytes =
    input.parkedTotalBytes !== undefined &&
    input.keptBytes !== undefined &&
    input.gitCheckoutRewrittenBytes !== undefined
      ? Math.max(0, input.parkedTotalBytes - input.keptBytes - input.gitCheckoutRewrittenBytes)
      : undefined
  const includeCopiedBytes = inc ? inc.copiedBytes : undefined
  const includeClonedBytes = inc ? inc.clonedBytes : undefined
  const includeFallbackCopiedBytes = inc ? inc.fallbackCopiedBytes : undefined
  const includeSkippedCount = inc ? inc.skippedCount : undefined
  const includeFailedCount = inc ? inc.failedCount : undefined
  const totalRewrittenBytes =
    input.gitCheckoutRewrittenBytes !== undefined && includeCopiedBytes !== undefined
      ? input.gitCheckoutRewrittenBytes + includeCopiedBytes
      : undefined
  const metricsComplete = Boolean(inc && input.checkoutMetricsComplete && inc.failedCount === 0)
  const metricsReason =
    input.checkoutMetricsReason ??
    (!inc ? 'include-copy-incomplete' : inc.failedCount > 0 ? 'include-copy-failed' : undefined)
  return {
    timestamp: new Date().toISOString(),
    event: 'reuse',
    repoId: input.repoId,
    slotPath: input.slotPath,
    slotName: input.slotName,
    generation: input.generation,
    previousBranch: input.previousBranch,
    newBranch: input.newBranch,
    fromCommit: input.fromCommit,
    toCommit: input.toCommit,
    parkedTotalBytes: input.parkedTotalBytes,
    keptBytes: input.keptBytes,
    unchangedTrackedBytes,
    savedBytes,
    gitCheckoutRewrittenBytes: input.gitCheckoutRewrittenBytes,
    gitCheckoutRewrittenFiles: input.gitCheckoutRewrittenFiles,
    gitCheckoutDeletedFiles: input.gitCheckoutDeletedFiles,
    gitCheckoutRewrittenEstimated: true,
    includeCopiedBytes,
    includeClonedBytes,
    includeFallbackCopiedBytes,
    includeSkippedCount,
    includeFailedCount,
    totalRewrittenBytes,
    parkedTotalFormatted: formatRecycleBytes(input.parkedTotalBytes),
    keptFormatted: formatRecycleBytes(input.keptBytes),
    unchangedTrackedFormatted: formatRecycleBytes(unchangedTrackedBytes),
    savedFormatted: formatRecycleBytes(savedBytes),
    gitCheckoutRewrittenFormatted: formatRecycleBytes(input.gitCheckoutRewrittenBytes),
    includeCopiedFormatted: formatRecycleBytes(includeCopiedBytes),
    includeClonedFormatted: formatRecycleBytes(includeClonedBytes),
    totalRewrittenFormatted: formatRecycleBytes(totalRewrittenBytes),
    metricsComplete,
    ...(metricsReason ? { metricsReason } : {}),
    durationMs: input.durationMs
  }
}

let testLogFilePathOverride: string | null = null
const writersByPath = new Map<string, BoundedLogFileWriter>()

export function getWorktreeRecycleLogFilePath(): string {
  return testLogFilePathOverride ?? join(getLogsDirectory(), RECYCLE_LOG_FILENAME)
}

export function setWorktreeRecycleLogFilePathForTests(filePath: string | null): void {
  testLogFilePathOverride = filePath
}

function getOrCreateWriter(filePath: string): BoundedLogFileWriter {
  const existing = writersByPath.get(filePath)
  if (existing) {
    return existing
  }
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 })
  const writer = createBoundedLogFileWriter({
    filePath,
    maxBytes: RECYCLE_LOG_MAX_BYTES,
    maxFiles: RECYCLE_LOG_MAX_FILES,
    batchWindowMs: RECYCLE_LOG_BATCH_WINDOW_MS,
    formatDroppedLine: (droppedEntries) =>
      `${JSON.stringify({ timestamp: new Date().toISOString(), event: 'log-dropped', droppedEntries })}\n`
  })
  writersByPath.set(filePath, writer)
  return writer
}

export function appendWorktreeRecycleLog(
  record: WorktreeRecycleLogRecord,
  options: { logFilePath?: string } = {}
): void {
  const filePath = options.logFilePath ?? getWorktreeRecycleLogFilePath()
  try {
    getOrCreateWriter(filePath).write(`${JSON.stringify(record)}\n`)
  } catch (error) {
    console.warn('[worktree-recycle] Failed to append recycle metrics log', error)
  }
  console.info(`[worktree-recycle] ${record.event}`, record)
}

export async function flushWorktreeRecycleLogs(): Promise<void> {
  await Promise.all([...writersByPath.values()].map((writer) => writer.flush()))
}

export function closeWorktreeRecycleLogs(): void {
  for (const writer of writersByPath.values()) {
    writer.close()
  }
  writersByPath.clear()
}
