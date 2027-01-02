import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { lstat, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'

export type RemovablePoolLockStage =
  | 'volume-admission'
  | 'workspace-lifecycle-claim'
  | 'journal-serial'
  | 'git-or-delete-guard'

const LOCK_STAGE_RANK: Record<RemovablePoolLockStage, number> = {
  'volume-admission': 1,
  'workspace-lifecycle-claim': 2,
  'journal-serial': 3,
  'git-or-delete-guard': 4
}

type LockOrderFrame = {
  readonly stages: readonly RemovablePoolLockStage[]
}

const lockOrderContext = new AsyncLocalStorage<LockOrderFrame>()

export function isHoldingRecycleJournalLock(): boolean {
  return lockOrderContext.getStore()?.stages.includes('journal-serial') === true
}

export function assertNotHoldingJournalSerial(operation: string): void {
  if (isHoldingRecycleJournalLock()) {
    throw new Error(
      `Lock ordering violation: cannot run ${operation} while holding the journal serializer.`
    )
  }
}

/**
 * Enforce strict lock ordering:
 * volume-admission -> workspace-lifecycle-claim -> journal-serial -> git-or-delete-guard.
 * Forbids acquiring an outer lock while holding an inner lock or re-entering journal-serial.
 */
export function runWithRemovablePoolLockStage<T>(
  stage: RemovablePoolLockStage,
  fn: () => Promise<T>
): Promise<T> {
  const current = lockOrderContext.getStore()?.stages ?? []
  if (stage === 'journal-serial' && current.includes('journal-serial')) {
    throw new Error('Lock ordering violation: nested journal-serial acquisition is forbidden.')
  }
  const highestHeld = current.reduce<RemovablePoolLockStage | null>((best, candidate) => {
    if (!best) {
      return candidate
    }
    return LOCK_STAGE_RANK[candidate] > LOCK_STAGE_RANK[best] ? candidate : best
  }, null)
  if (highestHeld && LOCK_STAGE_RANK[stage] < LOCK_STAGE_RANK[highestHeld]) {
    throw new Error(
      `Lock ordering violation: cannot acquire ${stage} while holding ${highestHeld}.`
    )
  }
  return lockOrderContext.run({ stages: [...current, stage] }, fn)
}

export type VolumeAdmissionLease = {
  readonly volumeKey: string
  readonly epoch: number
  readonly operationId: string
  readonly kind: 'normal' | 'drain-finalization'
  isValid: () => boolean
  release: () => void
}

/**
 * Synchronous per-volume admission gate with epoch-bound in-flight leases and out-of-queue drain.
 */
export class RemovableVolumeAdmissionGate {
  private open = false
  private draining = false
  private mountEpoch = 0
  private readonly activeLeases = new Set<VolumeAdmissionLease>()
  private readonly drainPermits = new Map<string, number>()
  private readonly drainWaiters = new Set<() => void>()

  constructor(readonly volumeKey: string) {}

  getEpoch(): number {
    return this.mountEpoch
  }

  isOpen(): boolean {
    return this.open && !this.draining
  }

  isDraining(): boolean {
    return this.draining
  }

  activeLeaseCount(): number {
    return this.activeLeases.size
  }

  hasActiveLease(operationId: string): boolean {
    for (const lease of this.activeLeases) {
      if (lease.operationId === operationId) {
        return true
      }
    }
    return false
  }

  openAdmission(epoch?: number): number {
    if (epoch !== undefined) {
      if (epoch < this.mountEpoch) {
        throw new Error(
          `Cannot open volume admission for stale epoch ${epoch} (current ${this.mountEpoch}).`
        )
      }
      this.mountEpoch = epoch
    } else if (this.mountEpoch === 0) {
      this.mountEpoch = 1
    }
    this.draining = false
    this.open = true
    return this.mountEpoch
  }

  /** Synchronously close admission and advance epoch so all stale leases and grants invalidate immediately. */
  closeAdmissionAndBumpEpoch(): number {
    this.open = false
    this.mountEpoch += 1
    return this.mountEpoch
  }

  acquireLease(expectedEpoch: number, operationId: string = randomUUID()): VolumeAdmissionLease {
    if (this.draining || !this.open) {
      throw new Error(`Volume admission is closed for ${this.volumeKey}.`)
    }
    if (expectedEpoch !== this.mountEpoch) {
      throw new Error(
        `Stale volume mount epoch ${expectedEpoch} (expected ${this.mountEpoch}) for ${this.volumeKey}.`
      )
    }
    return this.createLease(this.mountEpoch, operationId, 'normal')
  }

  registerDrainPermit(operationId: string): () => void {
    if (!this.draining) {
      throw new Error(`Drain permits can only be registered while draining ${this.volumeKey}.`)
    }
    this.drainPermits.set(operationId, this.mountEpoch)
    return () => {
      this.drainPermits.delete(operationId)
    }
  }

  acquireDrainFinalizationLease(operationId: string): VolumeAdmissionLease {
    if (!this.draining) {
      throw new Error(`Volume ${this.volumeKey} is not draining.`)
    }
    const permitEpoch = this.drainPermits.get(operationId)
    if (permitEpoch === undefined || permitEpoch !== this.mountEpoch) {
      throw new Error(`Missing or stale drain finalization permit for operation ${operationId}.`)
    }
    return this.createLease(permitEpoch, operationId, 'drain-finalization')
  }

  /** Close admission, advance epoch, and wait outside the journal queue until in-flight leases finish. */
  async drain(options: { timeoutMs?: number } = {}): Promise<{ epoch: number; drained: boolean }> {
    assertNotHoldingJournalSerial('volume drain')
    this.draining = true
    const epoch = this.closeAdmissionAndBumpEpoch()
    if (this.activeLeases.size === 0) {
      return { epoch, drained: true }
    }
    const timeoutMs = options.timeoutMs ?? 15_000
    const drained = await new Promise<boolean>((resolve) => {
      let settled = false
      const finish = (value: boolean): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        this.drainWaiters.delete(onEmpty)
        resolve(value)
      }
      const onEmpty = (): void => {
        if (this.activeLeases.size === 0) {
          finish(true)
        }
      }
      const timer = setTimeout(() => finish(false), timeoutMs)
      timer.unref?.()
      this.drainWaiters.add(onEmpty)
      onEmpty()
    })
    return { epoch, drained }
  }

  finishDrainToAbsent(): number {
    this.draining = false
    this.drainPermits.clear()
    return this.closeAdmissionAndBumpEpoch()
  }

  private createLease(
    leaseEpoch: number,
    operationId: string,
    kind: 'normal' | 'drain-finalization'
  ): VolumeAdmissionLease {
    let released = false
    const lease: VolumeAdmissionLease = {
      volumeKey: this.volumeKey,
      epoch: leaseEpoch,
      operationId,
      kind,
      isValid: () => !released && this.mountEpoch === leaseEpoch,
      release: () => {
        if (released) {
          return
        }
        released = true
        this.activeLeases.delete(lease)
        if (this.activeLeases.size === 0) {
          for (const waiter of this.drainWaiters) {
            waiter()
          }
        }
      }
    }
    this.activeLeases.add(lease)
    return lease
  }
}

const volumeGates = new Map<string, RemovableVolumeAdmissionGate>()

export function getRemovableVolumeAdmissionGate(volumeKey: string): RemovableVolumeAdmissionGate {
  const normalized = volumeKey.trim().toUpperCase()
  const existing = volumeGates.get(normalized)
  if (existing) {
    return existing
  }
  const gate = new RemovableVolumeAdmissionGate(normalized)
  volumeGates.set(normalized, gate)
  return gate
}

export const EXTERNAL_POOL_WRITER_LOCK_FILE = '.orca-removable-pool-writer.lock'

type WriterLockRecord = {
  version: 1
  poolId: string
  ownerToken: string
  leaseToken: string
  pid: number
  acquiredAt: number
}

export type ExternalPoolWriterLock = {
  readonly lockPath: string
  readonly leaseToken: string
  release: () => Promise<void>
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return getErrorCode(error) === 'EPERM'
  }
}

/**
 * Single-writer exclusive lockfile boundary rejecting concurrent multi-process / multi-profile writes.
 */
export async function acquireExternalPoolWriterLock(args: {
  rootPath: string
  poolId: string
  ownerToken: string
  pid?: number
}): Promise<ExternalPoolWriterLock> {
  const lockPath = join(args.rootPath, EXTERNAL_POOL_WRITER_LOCK_FILE)
  const leaseToken = randomUUID()
  const record: WriterLockRecord = {
    version: 1,
    poolId: args.poolId,
    ownerToken: args.ownerToken,
    leaseToken,
    pid: args.pid ?? process.pid,
    acquiredAt: Date.now()
  }
  const payload = `${JSON.stringify(record)}\n`

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await writeFile(lockPath, payload, { flag: 'wx', mode: 0o600, flush: true })
      let released = false
      return {
        lockPath,
        leaseToken,
        release: async () => {
          if (released) {
            return
          }
          released = true
          const raw = await readFile(lockPath, 'utf8').catch(() => null)
          if (!raw) {
            return
          }
          try {
            const parsed = JSON.parse(raw) as Partial<WriterLockRecord>
            if (parsed.leaseToken === leaseToken) {
              await unlink(lockPath).catch(() => undefined)
            }
          } catch {
            // Do not delete an unrecognized lock file owned by another writer.
          }
        }
      }
    } catch (error) {
      if (getErrorCode(error) !== 'EEXIST') {
        throw error
      }
      const stat = await lstat(lockPath).catch(() => null)
      if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error(`external_pool_writer_conflict: invalid writer lock entry at ${lockPath}.`)
      }
      const raw = await readFile(lockPath, 'utf8').catch(() => '')
      let existing: Partial<WriterLockRecord> | null = null
      try {
        existing = JSON.parse(raw) as Partial<WriterLockRecord>
      } catch {
        existing = null
      }
      const deadSameOwner =
        attempt === 0 &&
        existing?.version === 1 &&
        existing.ownerToken === args.ownerToken &&
        typeof existing.pid === 'number' &&
        !isProcessAlive(existing.pid)
      if (deadSameOwner) {
        await unlink(lockPath).catch(() => undefined)
        continue
      }
      throw new Error(
        `external_pool_writer_conflict: pool ${args.poolId} is currently locked by another writer.`
      )
    }
  }
  throw new Error(`external_pool_writer_conflict: could not acquire writer lock at ${lockPath}.`)
}
