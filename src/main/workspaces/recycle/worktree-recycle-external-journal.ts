import { readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { WORKTREE_RECYCLE_EXTERNAL_LOCK_PREFIX } from '../../../shared/worktree/recycle/worktree-recycle-types'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { canonicalWorktreePath } from '../../git/worktrees/catalog/worktree-path-comparison'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import { runWithRemovablePoolLockStage } from './removable-pool-admission'
import {
  getRecycleEntry as getLocalRecycleEntry,
  readRecycleEntries as readLocalRecycleEntries,
  type RecycleEntry as LocalRecycleEntry
} from './worktree-recycle-journal'

const externalTransactionPhase = lazyZodSchema(() =>
  z.enum([
    'creating',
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
    'removing',
    'evicting',
    'evicted',
    'pending'
  ])
)

const decimalString = () => z.string().regex(/^\d+$/)
const positiveDecimalString = () => z.string().regex(/^[1-9]\d*$/)
const gitOidString = () => z.string().regex(/^(?:[a-f\d]{40}|[a-f\d]{64})$/)

const stableProofShape = lazyZodSchema(() =>
  z.object({
    checkoutIno: positiveDecimalString(),
    checkoutBirthNs: decimalString(),
    adminIno: positiveDecimalString(),
    adminBirthNs: decimalString(),
    marker: z.string().min(1),
    lockReason: z
      .string()
      .min(WORKTREE_RECYCLE_EXTERNAL_LOCK_PREFIX.length + 3)
      .max(128)
      .startsWith(WORKTREE_RECYCLE_EXTERNAL_LOCK_PREFIX)
  })
)

const externalCheckoutEntryShape = lazyZodSchema(() =>
  z.object({
    hostId: z.literal('local'),
    scope: z.object({
      repoId: z.string().min(1),
      repoPath: z.string().min(1),
      poolId: z.string().min(1),
      root: z.string().min(1),
      volumeUuid: z.string().min(1)
    }),
    checkout: z.object({
      path: z.string().min(1),
      physicalPath: z.string().min(1),
      rootFileId: positiveDecimalString(),
      rootBirthNs: decimalString(),
      checkoutIno: positiveDecimalString(),
      checkoutBirthNs: decimalString(),
      admin: z.string().min(1),
      adminIno: positiveDecimalString(),
      adminBirthNs: decimalString(),
      marker: z.string().min(1),
      createdAt: z.number()
    }),
    id: z.uuid(),
    generation: z.number().int().positive(),
    instanceId: z.string().min(1),
    branch: z.string(),
    baseCommit: gitOidString(),
    keep: z.array(z.string()),
    declared: z.boolean().optional(),
    phase: externalTransactionPhase,
    operationId: z.string().min(1),
    configRevision: z.number().int().nonnegative(),
    lockReason: z
      .string()
      .min(WORKTREE_RECYCLE_EXTERNAL_LOCK_PREFIX.length + 3)
      .max(128)
      .startsWith(WORKTREE_RECYCLE_EXTERNAL_LOCK_PREFIX),
    stableProof: stableProofShape,
    targetBranch: z.string().optional(),
    expectedOid: gitOidString().optional(),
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

const externalJournalShape = z.lazy(() =>
  z.object({
    version: z.literal(1),
    entries: z.array(
      externalCheckoutEntryShape.extend({
        checking: z
          .object({
            head: z.string(),
            previous: externalCheckoutEntryShape.optional()
          })
          .optional(),
        interruptedPhase: externalTransactionPhase.optional()
      })
    )
  })
)

type ExternalRecycleJournal = z.infer<typeof externalJournalShape>
export type ExternalRecycleEntry = ExternalRecycleJournal['entries'][number]

export type ExternalRecycleScope = {
  repoId: string
  repoPath: string
  poolId: string
  root: string
  volumeUuid: string
}

export type ExternalRecycleMountSnapshot = {
  mountEpoch: number
  dev: bigint
  observedAt: number
}

export const EXTERNAL_RECYCLE_JOURNAL_FILE = 'worktree-recycle-external-v1.json'

/** Domain key: (profile, local, repoId, canonicalRepoPath, poolId, canonicalRoot). */
export function externalEntryDomainKey(
  profileDirectory: string,
  scope: ExternalRecycleScope
): string {
  return JSON.stringify([
    canonicalWorktreePath(profileDirectory),
    'local',
    scope.repoId,
    canonicalWorktreePath(scope.repoPath),
    scope.poolId,
    canonicalWorktreePath(scope.root)
  ])
}

const operations = new Map<string, Promise<void>>()
const journals = new Map<string, ExternalRecycleJournal>()
const existingFiles = new Set<string>()
const loads = new Map<string, Promise<void>>()
const loadFailures = new Map<string, Error>()
// Volatile per-mount dev snapshots live strictly in memory and never persist to disk.
const runtimeMountSnapshots = new Map<string, ExternalRecycleMountSnapshot>()

export function externalRecycleJournalFile(directory: string): string {
  return join(directory, EXTERNAL_RECYCLE_JOURNAL_FILE)
}

export function setExternalEntryMountSnapshot(
  entryId: string,
  snapshot: ExternalRecycleMountSnapshot
): void {
  runtimeMountSnapshots.set(entryId, snapshot)
}

export function getExternalEntryMountSnapshot(
  entryId: string
): ExternalRecycleMountSnapshot | undefined {
  return runtimeMountSnapshots.get(entryId)
}

export function invalidateExternalMountSnapshotsForEpoch(staleBelowOrEqualEpoch: number): void {
  for (const [entryId, snapshot] of runtimeMountSnapshots) {
    if (snapshot.mountEpoch <= staleBelowOrEqualEpoch) {
      runtimeMountSnapshots.delete(entryId)
    }
  }
}

export function clearExternalJournalCacheForTests(directory?: string): void {
  if (directory) {
    journals.delete(directory)
    existingFiles.delete(directory)
    loads.delete(directory)
    loadFailures.delete(directory)
    return
  }
  journals.clear()
  existingFiles.clear()
  loads.clear()
  loadFailures.clear()
  runtimeMountSnapshots.clear()
}

export function loadExternalRecycleJournal(directory: string): Promise<void> {
  const existing = loads.get(directory)
  if (existing) {
    return existing
  }
  const loading = readFile(externalRecycleJournalFile(directory), 'utf8')
    .then((data) => {
      journals.set(directory, externalJournalShape.parse(JSON.parse(data)))
      existingFiles.add(directory)
    })
    .catch((error: unknown) => {
      if (getErrorCode(error) !== 'ENOENT') {
        loadFailures.set(
          directory,
          new Error('The external worktree recycle journal cannot be read safely.', {
            cause: error
          })
        )
      }
    })
  loads.set(directory, loading)
  return loading
}

export async function withExternalRecycleJournal<T>(
  directory: string,
  operation: () => Promise<T>
): Promise<T> {
  return runWithRemovablePoolLockStage('journal-serial', async () => {
    await loadExternalRecycleJournal(directory)
    return runKeyedSerializedOperation(operations, directory, operation)
  })
}

export function readExternalRecycleEntries(directory: string): readonly ExternalRecycleEntry[] {
  const failure = loadFailures.get(directory)
  if (failure) {
    throw failure
  }
  return journals.get(directory)?.entries ?? []
}

function externalEntryTrackedPaths(row: ExternalRecycleEntry): string[] {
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

export function externalRecycleEntryMatchesPath(row: ExternalRecycleEntry, path: string): boolean {
  const pathKey = canonicalWorktreePath(path).normalize('NFC')
  return externalEntryTrackedPaths(row).some(
    (candidate) => canonicalWorktreePath(candidate).normalize('NFC') === pathKey
  )
}

/** Reject any attempt for the external journal and local journal to manage the same slot ID or path. */
export function assertNoDualJournalSlotOwnership(
  directory: string,
  candidate: Pick<
    ExternalRecycleEntry,
    'id' | 'scope' | 'checkout' | 'phase' | 'slotMoveTargetPath' | 'interruptedPhase'
  >
): void {
  const localEntries = readLocalRecycleEntries(directory)
  const candidatePaths = new Set(
    externalEntryTrackedPaths(candidate as ExternalRecycleEntry).map((p) =>
      canonicalWorktreePath(p).normalize('NFC')
    )
  )
  for (const local of localEntries) {
    if (local.id === candidate.id) {
      throw new Error(
        `Dual-journal slot conflict: slot ${candidate.id} already exists in local journal.`
      )
    }
    if (local.phase === 'evicted' || local.scope.repoId !== candidate.scope.repoId) {
      continue
    }
    const localPath = canonicalWorktreePath(local.checkout.path).normalize('NFC')
    const localPhysical = canonicalWorktreePath(local.checkout.physicalPath).normalize('NFC')
    if (candidatePaths.has(localPath) || candidatePaths.has(localPhysical)) {
      throw new Error(
        `Dual-journal path conflict: ${candidate.checkout.path} is already managed by local journal.`
      )
    }
  }
}

export async function updateExternalRecycleEntries(
  directory: string,
  mutate: (entries: readonly ExternalRecycleEntry[]) => ExternalRecycleEntry[]
): Promise<void> {
  const entries = mutate(readExternalRecycleEntries(directory))
  // Do not create worktree-recycle-external-v1.json on disk when there are no external entries yet.
  if (entries.length === 0 && !existingFiles.has(directory)) {
    journals.delete(directory)
    return
  }
  for (const entry of entries) {
    assertNoDualJournalSlotOwnership(directory, entry)
  }
  const journal: ExternalRecycleJournal = { version: 1, entries }
  const file = externalRecycleJournalFile(directory)
  await writeFileDurable(durableWriteTempPath(file), file, JSON.stringify(journal), 0o600)
  existingFiles.add(directory)
  journals.set(directory, journal)
}

export async function writeExternalRecycleEntry(
  directory: string,
  entry: ExternalRecycleEntry,
  remove = false
): Promise<void> {
  await updateExternalRecycleEntries(directory, (existing) => {
    const entries = existing.filter((row) => row.id !== entry.id)
    return remove ? entries : [...entries, entry]
  })
}

export function getExternalRecycleEntryById(
  directory: string,
  id: string
): ExternalRecycleEntry | undefined {
  return readExternalRecycleEntries(directory).find((row) => row.id === id)
}

export function getExternalRecycleEntry(
  directory: string,
  repoId: string,
  path: string
): ExternalRecycleEntry | undefined {
  let evictedMatch: ExternalRecycleEntry | undefined
  for (const row of readExternalRecycleEntries(directory)) {
    if (row.scope.repoId !== repoId || !externalRecycleEntryMatchesPath(row, path)) {
      continue
    }
    if (row.phase !== 'evicted') {
      return row
    }
    evictedMatch ??= row
  }
  return evictedMatch
}

export function hasOwnedExternalPoolEntries(
  directory: string | undefined,
  repoId: string,
  poolId?: string
): boolean {
  if (!directory) {
    return false
  }
  return readExternalRecycleEntries(directory).some(
    (row) =>
      row.scope.repoId === repoId &&
      (poolId === undefined || row.scope.poolId === poolId) &&
      row.phase !== 'evicted'
  )
}

/** Lock reasons of non-active external slots that must be hidden from user-facing worktree listings. */
export function hiddenExternalPoolLockReasons(
  directory: string | undefined,
  repoId: string
): Set<string> {
  const hidden = new Set<string>()
  if (!directory) {
    return hidden
  }
  for (const row of readExternalRecycleEntries(directory)) {
    if (row.scope.repoId === repoId && row.phase !== 'active' && row.phase !== 'evicted') {
      hidden.add(row.lockReason)
    }
  }
  return hidden
}

export type RecycleJournalSource = 'local' | 'external'

export type RoutedRecycleEntry =
  | { source: 'local'; entry: LocalRecycleEntry }
  | { source: 'external'; entry: ExternalRecycleEntry }

/** Route reads cleanly by source without ever allowing dual ownership of a slot/path. */
export function getRoutedRecycleEntry(
  directory: string,
  repoId: string,
  path: string,
  source?: RecycleJournalSource
): RoutedRecycleEntry | undefined {
  if (source === 'local') {
    const entry = getLocalRecycleEntry(directory, repoId, path)
    return entry ? { source: 'local', entry } : undefined
  }
  if (source === 'external') {
    const entry = getExternalRecycleEntry(directory, repoId, path)
    return entry ? { source: 'external', entry } : undefined
  }
  const local = getLocalRecycleEntry(directory, repoId, path)
  const external = getExternalRecycleEntry(directory, repoId, path)
  if (local && external && local.phase !== 'evicted' && external.phase !== 'evicted') {
    throw new Error(
      `Dual-journal path conflict: ${path} is active in both local and external journals.`
    )
  }
  if (external && external.phase !== 'evicted') {
    return { source: 'external', entry: external }
  }
  if (local) {
    return { source: 'local', entry: local }
  }
  return external ? { source: 'external', entry: external } : undefined
}
