import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { bumpWorktreeScanGeneration } from '../../git/worktrees/catalog/worktree-scan-cache'
import { isWorktreePathMissing } from '../removal/worktree-removal-safety'
import {
  getRemovableVolumeAdmissionGate,
  runWithRemovablePoolLockStage
} from './removable-pool-admission'
import { verifyRemovableRecycleCheckout } from './removable-pool-checkout-proof'
import { inspectRemovableWorktreeLock } from './removable-pool-lock'
import {
  getExternalEntryMountSnapshot,
  readExternalRecycleEntries,
  setExternalEntryMountSnapshot,
  withExternalRecycleJournal,
  writeExternalRecycleEntry,
  type ExternalRecycleEntry
} from './worktree-recycle-external-journal'

export type ExternalRecycleInstanceReader = (
  entry: ExternalRecycleEntry
) =>
  | Pick<
      WorktreeMeta,
      'instanceId' | 'recycleCheckoutProof' | 'archivedCheckout' | 'externalRecycleBinding'
    >
  | undefined

export type RecoverRemovablePoolResult = {
  readonly poolId: string
  readonly mountEpoch: number
  readonly recovered: number
  readonly quarantined: number
  readonly skippedActiveLease: number
}

const inFlightRecoveries = new Map<string, Promise<RecoverRemovablePoolResult>>()
const completedEpochs = new Map<string, RecoverRemovablePoolResult>()

function recoveryKey(
  directory: string,
  repoId: string,
  poolId: string,
  mountEpoch: number
): string {
  return `${directory}\0${repoId}\0${poolId}\0${mountEpoch}`
}

export function clearRemovablePoolRecoveryStateForTests(): void {
  inFlightRecoveries.clear()
  completedEpochs.clear()
}

async function quarantineExternalRecoveredEntry(
  directory: string,
  entry: ExternalRecycleEntry,
  error: unknown
): Promise<void> {
  const detail = error instanceof Error ? error.message : String(error)
  await writeExternalRecycleEntry(directory, {
    ...entry,
    phase: 'pending',
    interruptedPhase: entry.interruptedPhase ?? entry.phase,
    diagnostic: `${entry.phase}: ${detail}`.slice(0, 1600)
  })
}

function stableProofMatchesMeta(
  entry: ExternalRecycleEntry,
  meta: ReturnType<ExternalRecycleInstanceReader>
): boolean {
  const bindingProof = meta?.externalRecycleBinding?.stableProof
  if (bindingProof) {
    return (
      bindingProof.marker === entry.stableProof.marker &&
      bindingProof.checkoutIno === entry.stableProof.checkoutIno &&
      bindingProof.checkoutBirthNs === entry.stableProof.checkoutBirthNs &&
      bindingProof.adminIno === entry.stableProof.adminIno &&
      bindingProof.adminBirthNs === entry.stableProof.adminBirthNs
    )
  }
  const proof = meta?.recycleCheckoutProof
  if (!proof) {
    return false
  }
  return (
    proof.marker === entry.stableProof.marker &&
    proof.directoryIdentity === `${entry.checkout.checkoutIno}:${entry.checkout.checkoutBirthNs}`
  )
}

async function reconcileInterruptedExternalEntry(args: {
  directory: string
  entry: ExternalRecycleEntry
  mountEpoch: number
  ownerToken: string
  readInstance?: ExternalRecycleInstanceReader
}): Promise<void> {
  const { directory, entry, mountEpoch, ownerToken, readInstance } = args
  const { scope, checkout } = entry
  const recovered: ExternalRecycleEntry = {
    ...entry,
    diagnostic: undefined,
    interruptedPhase: undefined
  }
  const rows = await readWorktreeList(scope.repoPath)
  const row = rows.find((candidate) => areWorktreePathsEqual(candidate.path, checkout.path))
  const meta = readInstance?.(entry)

  if (entry.phase === 'reserved') {
    const verified = await verifyRemovableRecycleCheckout({
      repoPath: scope.repoPath,
      rootPath: scope.root,
      checkoutPath: checkout.path,
      adminPath: checkout.admin,
      volumeUuid: scope.volumeUuid,
      expectedVolumeUuid: scope.volumeUuid,
      ownerToken,
      expectedOwnerToken: ownerToken,
      expectedRootFileId: checkout.rootFileId,
      expectedRootBirthNs: checkout.rootBirthNs,
      expectedProof: entry.stableProof,
      expectedGit: { detached: true, allowedHeads: [entry.baseCommit] },
      mountEpoch,
      previousDevSnapshot: getExternalEntryMountSnapshot(entry.id)?.dev
    })
    setExternalEntryMountSnapshot(entry.id, {
      mountEpoch: verified.mountEpoch,
      dev: verified.dev,
      observedAt: Date.now()
    })
    await writeExternalRecycleEntry(directory, {
      ...recovered,
      phase: 'idle',
      nextInstanceId: undefined,
      nextBranch: undefined,
      nextBaseCommit: undefined,
      targetBranch: undefined,
      expectedOid: undefined
    })
    bumpWorktreeScanGeneration(scope.repoPath)
    return
  }

  if (entry.phase === 'checking') {
    if (
      !meta ||
      meta.instanceId !== entry.instanceId ||
      meta.archivedCheckout ||
      !stableProofMatchesMeta(entry, meta) ||
      !row ||
      row.branch !== entry.branch ||
      (entry.checking && row.head !== entry.checking.head)
    ) {
      throw new Error('Checking state cannot be uniquely proven unchanged.')
    }
    const lock = await inspectRemovableWorktreeLock(checkout.admin, entry.lockReason)
    if (lock.status !== 'owned') {
      throw new Error(`Permanent external lock is ${lock.status}; cannot restore checking state.`)
    }
    const verified = await verifyRemovableRecycleCheckout({
      repoPath: scope.repoPath,
      rootPath: scope.root,
      checkoutPath: checkout.path,
      adminPath: checkout.admin,
      volumeUuid: scope.volumeUuid,
      expectedVolumeUuid: scope.volumeUuid,
      ownerToken,
      expectedOwnerToken: ownerToken,
      expectedRootFileId: checkout.rootFileId,
      expectedRootBirthNs: checkout.rootBirthNs,
      expectedProof: entry.stableProof,
      expectedGit: {
        branch: entry.branch,
        allowedHeads: entry.checking ? [entry.checking.head] : [entry.baseCommit]
      },
      mountEpoch,
      previousDevSnapshot: getExternalEntryMountSnapshot(entry.id)?.dev
    })
    setExternalEntryMountSnapshot(entry.id, {
      mountEpoch: verified.mountEpoch,
      dev: verified.dev,
      observedAt: Date.now()
    })
    await writeExternalRecycleEntry(directory, {
      ...recovered,
      phase: 'active',
      checking: undefined,
      nextInstanceId: entry.instanceId
    })
    bumpWorktreeScanGeneration(scope.repoPath)
    return
  }

  if (entry.phase === 'publishing') {
    const targetBranch =
      entry.targetBranch ?? (entry.nextBranch ? `refs/heads/${entry.nextBranch}` : undefined)
    const expectedOid = entry.expectedOid ?? entry.nextBaseCommit
    if (
      !entry.nextInstanceId ||
      !targetBranch ||
      !expectedOid ||
      !meta ||
      meta.instanceId !== entry.nextInstanceId ||
      meta.archivedCheckout ||
      !stableProofMatchesMeta(entry, meta) ||
      !row ||
      row.branch !== targetBranch ||
      row.head !== expectedOid
    ) {
      throw new Error('Publishing state does not fully match persisted metadata and Git checkout.')
    }
    const lock = await inspectRemovableWorktreeLock(checkout.admin, entry.lockReason)
    if (lock.status !== 'owned') {
      throw new Error(`Permanent external lock is ${lock.status}; cannot complete publish.`)
    }
    const verified = await verifyRemovableRecycleCheckout({
      repoPath: scope.repoPath,
      rootPath: scope.root,
      checkoutPath: checkout.path,
      adminPath: checkout.admin,
      volumeUuid: scope.volumeUuid,
      expectedVolumeUuid: scope.volumeUuid,
      ownerToken,
      expectedOwnerToken: ownerToken,
      expectedRootFileId: checkout.rootFileId,
      expectedRootBirthNs: checkout.rootBirthNs,
      expectedProof: entry.stableProof,
      expectedGit: { branch: targetBranch, allowedHeads: [expectedOid] },
      mountEpoch,
      previousDevSnapshot: getExternalEntryMountSnapshot(entry.id)?.dev
    })
    setExternalEntryMountSnapshot(entry.id, {
      mountEpoch: verified.mountEpoch,
      dev: verified.dev,
      observedAt: Date.now()
    })
    await writeExternalRecycleEntry(directory, {
      ...recovered,
      phase: 'active',
      branch: targetBranch,
      baseCommit: expectedOid,
      instanceId: entry.nextInstanceId
    })
    bumpWorktreeScanGeneration(scope.repoPath)
    return
  }

  if (entry.phase === 'retiring') {
    if (!readInstance || meta) {
      throw new Error('Retiring checkout still has active metadata or cannot verify removal.')
    }
    const lock = await inspectRemovableWorktreeLock(checkout.admin, entry.lockReason)
    if (lock.status !== 'owned') {
      throw new Error(
        `Permanent external lock is ${lock.status}; cannot transition retiring to idle.`
      )
    }
    const verified = await verifyRemovableRecycleCheckout({
      repoPath: scope.repoPath,
      rootPath: scope.root,
      checkoutPath: checkout.path,
      adminPath: checkout.admin,
      volumeUuid: scope.volumeUuid,
      expectedVolumeUuid: scope.volumeUuid,
      ownerToken,
      expectedOwnerToken: ownerToken,
      expectedRootFileId: checkout.rootFileId,
      expectedRootBirthNs: checkout.rootBirthNs,
      expectedProof: entry.stableProof,
      expectedGit: { detached: true, allowedHeads: [entry.baseCommit] },
      mountEpoch,
      previousDevSnapshot: getExternalEntryMountSnapshot(entry.id)?.dev
    })
    setExternalEntryMountSnapshot(entry.id, {
      mountEpoch: verified.mountEpoch,
      dev: verified.dev,
      observedAt: Date.now()
    })
    await writeExternalRecycleEntry(directory, {
      ...recovered,
      phase: 'idle',
      checking: undefined,
      nextInstanceId: undefined,
      nextBranch: undefined,
      nextBaseCommit: undefined,
      targetBranch: undefined,
      expectedOid: undefined
    })
    bumpWorktreeScanGeneration(scope.repoPath)
    return
  }

  if (entry.phase === 'evicting') {
    if (!row && (await isWorktreePathMissing(checkout.path))) {
      await writeExternalRecycleEntry(directory, { ...recovered, phase: 'evicted' })
      bumpWorktreeScanGeneration(scope.repoPath)
      return
    }
    throw new Error('Evicting external checkout still exists or remains registered in Git.')
  }

  // `creating`, `parking`, `cleaning`, `claiming`, `removing`: never execute destructive cleanup on remount.
  const observed = row ? `${row.branch || 'detached'} at ${row.head}` : 'unregistered'
  throw new Error(
    `Cannot safely auto-recover external phase ${entry.phase} (${observed}); quarantined to pending.`
  )
}

/**
 * Single-flight recovery per `(directory, repoId, poolId, mountEpoch)`.
 * Skips entries whose `operationId` still holds an active lease and quarantines non-uniquely-provable rows to `pending`.
 */
export function recoverRemovablePoolTransactions(args: {
  directory: string
  repoId: string
  poolId: string
  volumeUuid: string
  mountEpoch: number
  ownerToken: string
  readInstance?: ExternalRecycleInstanceReader
  hasActiveLease?: (operationId: string) => boolean
}): Promise<RecoverRemovablePoolResult> {
  const key = recoveryKey(args.directory, args.repoId, args.poolId, args.mountEpoch)
  const settled = completedEpochs.get(key)
  if (settled) {
    return Promise.resolve(settled)
  }
  const existing = inFlightRecoveries.get(key)
  if (existing) {
    return existing
  }

  const gate = getRemovableVolumeAdmissionGate(args.volumeUuid)
  const isLeaseActive = (operationId: string): boolean =>
    Boolean(args.hasActiveLease?.(operationId)) || gate.hasActiveLease(operationId)

  const run = runWithRemovablePoolLockStage('volume-admission', () =>
    withExternalRecycleJournal(args.directory, async (): Promise<RecoverRemovablePoolResult> => {
      let recovered = 0
      let quarantined = 0
      let skippedActiveLease = 0
      const entries = readExternalRecycleEntries(args.directory).filter(
        (row) => row.scope.repoId === args.repoId && row.scope.poolId === args.poolId
      )
      for (const entry of entries) {
        if (
          entry.phase === 'idle' ||
          entry.phase === 'active' ||
          entry.phase === 'evicted' ||
          entry.phase === 'pending'
        ) {
          continue
        }
        if (isLeaseActive(entry.operationId)) {
          skippedActiveLease += 1
          continue
        }
        try {
          await reconcileInterruptedExternalEntry({
            directory: args.directory,
            entry,
            mountEpoch: args.mountEpoch,
            ownerToken: args.ownerToken,
            readInstance: args.readInstance
          })
          recovered += 1
        } catch (error) {
          await quarantineExternalRecoveredEntry(args.directory, entry, error)
          quarantined += 1
        }
      }
      const result: RecoverRemovablePoolResult = {
        poolId: args.poolId,
        mountEpoch: args.mountEpoch,
        recovered,
        quarantined,
        skippedActiveLease
      }
      completedEpochs.set(key, result)
      return result
    })
  ).finally(() => {
    inFlightRecoveries.delete(key)
  })

  inFlightRecoveries.set(key, run)
  return run
}
