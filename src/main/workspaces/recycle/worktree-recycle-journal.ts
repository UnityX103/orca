import { readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import { canonicalWorktreePath } from '../../git/worktrees/catalog/worktree-path-comparison'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { RecycleScope } from './worktree-recycle-git'

const transactionPhase = lazyZodSchema(() =>
  z.enum([
    'checking',
    'parking',
    'cleaning',
    'retiring',
    'migrating',
    'idle',
    'reserved',
    'claiming',
    'publishing',
    'active',
    'evicting',
    'evicted',
    'pending'
  ])
)

const checkoutEntryShape = lazyZodSchema(() =>
  z.object({
    hostId: z.literal('local'),
    scope: z.object({ repoId: z.string(), repoPath: z.string(), root: z.string() }),
    checkout: z.object({
      path: z.string(),
      physicalPath: z.string(),
      identity: z.string(),
      rootIdentity: z.string(),
      admin: z.string(),
      adminIdentity: z.string(),
      marker: z.string(),
      createdAt: z.number()
    }),
    id: z.uuid(),
    generation: z.number().int().positive(),
    instanceId: z.string().min(1),
    branch: z.string(),
    baseCommit: z.string().regex(/^(?:[a-f\d]{40}|[a-f\d]{64})$/),
    keep: z.array(z.string()),
    declared: z.boolean().optional(),
    phase: transactionPhase,
    slotMoveTargetPath: z.string().optional(),
    metrics: z
      .object({
        parkedTotalBytes: z.number().nonnegative().optional(),
        keptBytes: z.number().nonnegative().optional(),
        cleanedBytes: z.number().nonnegative().optional(),
        trackedBytes: z.number().nonnegative().optional(),
        complete: z.boolean().optional()
      })
      .optional(),
    nextInstanceId: z.string().optional(),
    nextBranch: z.string().optional(),
    nextBaseCommit: z.string().optional(),
    diagnostic: z.string().optional()
  })
)

const journalShape = z.lazy(() =>
  z.object({
    version: z.literal(1),
    entries: z.array(
      checkoutEntryShape.extend({
        checking: z
          .object({
            head: z.string(),
            previous: checkoutEntryShape.optional()
          })
          .optional(),
        interruptedPhase: transactionPhase.optional()
      })
    )
  })
)

type RecycleJournal = z.infer<typeof journalShape>
export type RecycleEntry = RecycleJournal['entries'][number]

export function entryScopeKey(scope: RecycleScope): string {
  return JSON.stringify([
    scope.repoId,
    canonicalWorktreePath(scope.repoPath),
    canonicalWorktreePath(scope.root)
  ])
}

const operations = new Map<string, Promise<void>>()
const journals = new Map<string, RecycleJournal>()
const loads = new Map<string, Promise<void>>()
const loadFailures = new Map<string, Error>()

function journalFile(directory: string): string {
  return join(directory, 'worktree-recycle-v1.json')
}

export function loadRecycleJournal(directory: string): Promise<void> {
  const existing = loads.get(directory)
  if (existing) {
    return existing
  }
  const loading = readFile(journalFile(directory), 'utf8')
    .then((data) => {
      journals.set(directory, journalShape.parse(JSON.parse(data)))
    })
    .catch((error: unknown) => {
      if (getErrorCode(error) !== 'ENOENT') {
        loadFailures.set(
          directory,
          new Error('The worktree recycle journal cannot be read safely.', { cause: error })
        )
      }
    })
  loads.set(directory, loading)
  return loading
}

export async function withRecycleJournal<T>(
  directory: string,
  operation: () => Promise<T>
): Promise<T> {
  await loadRecycleJournal(directory)
  return runKeyedSerializedOperation(operations, directory, operation)
}

export function readRecycleEntries(directory: string): readonly RecycleEntry[] {
  const failure = loadFailures.get(directory)
  if (failure) {
    throw failure
  }
  return journals.get(directory)?.entries ?? []
}

export async function writeRecycleEntry(
  directory: string,
  entry: RecycleEntry,
  remove = false
): Promise<void> {
  await updateRecycleEntries(directory, (existing) => {
    const entries = existing.filter((row) => row.id !== entry.id)
    return remove ? entries : [...entries, entry]
  })
}

export async function updateRecycleEntries(
  directory: string,
  mutate: (entries: readonly RecycleEntry[]) => RecycleEntry[]
): Promise<void> {
  const entries = mutate(readRecycleEntries(directory))
  const journal: RecycleJournal = { version: 1, entries }
  const file = journalFile(directory)
  await writeFileDurable(durableWriteTempPath(file), file, JSON.stringify(journal), 0o600)
  journals.set(directory, journal)
}

export function getRecycleEntryById(directory: string, id: string): RecycleEntry | undefined {
  return readRecycleEntries(directory).find((row) => row.id === id)
}

export function recycleEntryTrackedPaths(row: RecycleEntry): string[] {
  const paths = [row.checkout.path, row.checkout.physicalPath]
  if (
    row.slotMoveTargetPath &&
    (row.phase === 'migrating' || (row.phase === 'pending' && row.interruptedPhase === 'migrating'))
  ) {
    paths.push(row.slotMoveTargetPath)
    const physicalTargetPath = join(
      dirname(row.checkout.physicalPath),
      basename(row.slotMoveTargetPath)
    )
    if (physicalTargetPath !== row.slotMoveTargetPath) {
      paths.push(physicalTargetPath)
    }
  }
  return paths
}

export function recycleEntryMatchesPath(row: RecycleEntry, path: string): boolean {
  const pathKey = canonicalWorktreePath(path).normalize('NFC')
  return recycleEntryTrackedPaths(row).some(
    (candidate) => canonicalWorktreePath(candidate).normalize('NFC') === pathKey
  )
}

export function getRecycleEntry(
  directory: string,
  repoId: string,
  path: string
): RecycleEntry | undefined {
  let evictedMatch: RecycleEntry | undefined
  for (const row of readRecycleEntries(directory)) {
    if (row.scope.repoId !== repoId || !recycleEntryMatchesPath(row, path)) {
      continue
    }
    if (row.phase !== 'evicted') {
      return row
    }
    evictedMatch ??= row
  }
  return evictedMatch
}
