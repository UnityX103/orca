import type { WorktreeRecycleExternalPoolSettings } from '../../../shared/worktree/recycle/worktree-recycle-types'
import { watchForPathAvailability } from '../../filesystem/path-availability-watch'
import {
  getRemovableVolumeAdmissionGate,
  type RemovableVolumeAdmissionGate
} from './removable-pool-admission'
import {
  parseDiskutilInfoPlist,
  probeDiskutilVolumeInfo,
  validateDiskutilEligibility,
  verifyRemovablePathChain,
  type DiskutilInfoRunner,
  type DiskutilVolumeInfo,
  type RemovablePoolBlockReason
} from './removable-pool-diskutil'
import {
  REMOVABLE_POOL_MARKER_FILE,
  bindRemovablePoolRoot,
  generateRemovablePoolOwnerToken,
  verifyRemovablePoolRootMarker,
  type BindRemovablePoolRootArgs,
  type RemovablePoolRootMarker
} from './removable-pool-marker'
import { invalidateExternalMountSnapshotsForEpoch } from './worktree-recycle-external-journal'

export {
  REMOVABLE_POOL_MARKER_FILE,
  bindRemovablePoolRoot,
  generateRemovablePoolOwnerToken,
  parseDiskutilInfoPlist,
  probeDiskutilVolumeInfo,
  verifyRemovablePoolRootMarker
}
export type {
  BindRemovablePoolRootArgs,
  DiskutilInfoRunner,
  DiskutilVolumeInfo,
  RemovablePoolBlockReason,
  RemovablePoolRootMarker
}

export type RemovablePoolVolumeState =
  | 'unknown'
  | 'probing'
  | 'online'
  | 'absent'
  | 'blocked'
  | 'draining'
  | 'unmounting'

export type RemovablePoolProbeResult =
  | {
      status: 'online'
      diskutil: DiskutilVolumeInfo
      rootDev: bigint
      rootFileId: string
      rootBirthNs: string
      physicalMountPath: string
      physicalRootPath: string
      marker: RemovablePoolRootMarker
    }
  | {
      status: 'absent'
      reason: string
    }
  | {
      status: 'blocked'
      code: RemovablePoolBlockReason
      reason: string
      diskutil?: DiskutilVolumeInfo
    }

export type ProbeRemovablePoolRootArgs = {
  externalPool: WorktreeRecycleExternalPoolSettings
  repoId: string
  ownerToken: string
  commonDirIdentity: string
  platform?: NodeJS.Platform
  diskutilRunner?: DiskutilInfoRunner
}

/**
 * Full read-only probe of a bound macOS APFS removable recycle pool root.
 */
export async function probeRemovablePoolRoot(
  args: ProbeRemovablePoolRootArgs
): Promise<RemovablePoolProbeResult> {
  const platform = args.platform ?? process.platform
  if (platform !== 'darwin') {
    return {
      status: 'blocked',
      code: 'unsupported-platform',
      reason: 'Removable APFS recycle pools are supported only on macOS.'
    }
  }

  const chain = await verifyRemovablePathChain(
    args.externalPool.mountPath,
    args.externalPool.rootPath
  )
  if (!chain.ok) {
    return chain.status === 'absent'
      ? { status: 'absent', reason: chain.reason }
      : { status: 'blocked', code: chain.code, reason: chain.reason }
  }

  const runDiskutil = args.diskutilRunner ?? probeDiskutilVolumeInfo
  const diskutil = await runDiskutil(chain.physicalMountPath)
  const volumeCheck = validateDiskutilEligibility(
    diskutil,
    chain.physicalMountPath,
    args.externalPool.volumeUuid
  )
  if (!volumeCheck.ok) {
    return {
      status: 'blocked',
      code: volumeCheck.code,
      reason: volumeCheck.reason,
      ...(diskutil ? { diskutil } : {})
    }
  }

  if (
    chain.rootFileId !== args.externalPool.rootFileId ||
    chain.rootBirthNs !== args.externalPool.rootBirthNs
  ) {
    return {
      status: 'blocked',
      code: 'root-identity-mismatch',
      reason: 'External pool root inode or birth timestamp no longer matches the bound directory.',
      diskutil: volumeCheck.diskutil
    }
  }

  const markerCheck = await verifyRemovablePoolRootMarker({
    rootPath: chain.physicalRootPath,
    rootDev: chain.rootDev,
    expectedPoolId: args.externalPool.poolId,
    expectedVolumeUuid: args.externalPool.volumeUuid,
    expectedRepoId: args.repoId,
    expectedOwnerToken: args.ownerToken,
    expectedCommonDirIdentity: args.commonDirIdentity
  })
  if (!markerCheck.ok) {
    return {
      status: 'blocked',
      code: markerCheck.code,
      reason: markerCheck.reason,
      diskutil: volumeCheck.diskutil
    }
  }

  return {
    status: 'online',
    diskutil: volumeCheck.diskutil,
    rootDev: chain.rootDev,
    rootFileId: chain.rootFileId,
    rootBirthNs: chain.rootBirthNs,
    physicalMountPath: chain.physicalMountPath,
    physicalRootPath: chain.physicalRootPath,
    marker: markerCheck.marker
  }
}

export type RemovablePoolMonitorSnapshot = {
  state: RemovablePoolVolumeState
  mountEpoch: number
  lastProbe: RemovablePoolProbeResult | null
}

/**
 * State machine for a bound removable APFS volume:
 * unknown -> probing -> online | absent | blocked
 * online -> draining -> unmounting -> absent
 * Increments mountEpoch immediately on every departure from online and discards stale-epoch probes.
 */
export class RemovablePoolVolumeMonitor {
  private state: RemovablePoolVolumeState = 'unknown'
  private lastProbe: RemovablePoolProbeResult | null = null
  private inFlightProbe: Promise<RemovablePoolMonitorSnapshot> | null = null
  private followUpProbeRequested = false
  private stopWatch: (() => void) | null = null
  private disposed = false
  private readonly rootPath: string
  private readonly gate: RemovableVolumeAdmissionGate
  private readonly probeFn: () => Promise<RemovablePoolProbeResult>
  private readonly onEpochInvalidated?: (newEpoch: number, state: RemovablePoolVolumeState) => void

  constructor(args: {
    volumeKey: string
    rootPath: string
    gate?: RemovableVolumeAdmissionGate
    probeFn: () => Promise<RemovablePoolProbeResult>
    onEpochInvalidated?: (newEpoch: number, state: RemovablePoolVolumeState) => void
  }) {
    this.rootPath = args.rootPath
    this.gate = args.gate ?? getRemovableVolumeAdmissionGate(args.volumeKey)
    this.probeFn = args.probeFn
    this.onEpochInvalidated = args.onEpochInvalidated
  }

  getSnapshot(): RemovablePoolMonitorSnapshot {
    return {
      state: this.state,
      mountEpoch: this.gate.getEpoch(),
      lastProbe: this.lastProbe
    }
  }

  getAdmissionGate(): RemovableVolumeAdmissionGate {
    return this.gate
  }

  private invalidateEpochForState(nextState: RemovablePoolVolumeState): void {
    const previousEpoch = this.gate.getEpoch()
    const newEpoch = this.gate.closeAdmissionAndBumpEpoch()
    invalidateExternalMountSnapshotsForEpoch(previousEpoch)
    this.state = nextState
    this.onEpochInvalidated?.(newEpoch, nextState)
  }

  /** Coalesce concurrent probes and discard results whose start epoch was superseded mid-flight. */
  probe(): Promise<RemovablePoolMonitorSnapshot> {
    if (this.disposed || this.state === 'draining' || this.state === 'unmounting') {
      return Promise.resolve(this.getSnapshot())
    }
    if (this.inFlightProbe) {
      this.followUpProbeRequested = true
      return this.inFlightProbe
    }
    const run = this.runSingleProbe().finally(() => {
      this.inFlightProbe = null
      if (
        this.followUpProbeRequested &&
        !this.disposed &&
        this.state !== 'draining' &&
        this.state !== 'unmounting'
      ) {
        this.followUpProbeRequested = false
        void this.probe()
      }
    })
    this.inFlightProbe = run
    return run
  }

  private async runSingleProbe(): Promise<RemovablePoolMonitorSnapshot> {
    const wasOnline = this.state === 'online'
    const startEpoch = this.gate.getEpoch()
    if (!wasOnline) {
      this.state = 'probing'
    }
    let result: RemovablePoolProbeResult
    try {
      result = await this.probeFn()
    } catch (error) {
      result = {
        status: 'blocked',
        code: 'diskutil-unavailable',
        reason: error instanceof Error ? error.message : String(error)
      }
    }

    if (
      this.disposed ||
      this.state === 'draining' ||
      this.state === 'unmounting' ||
      this.gate.getEpoch() !== startEpoch
    ) {
      return this.getSnapshot()
    }

    this.lastProbe = result
    if (result.status === 'online') {
      const targetEpoch = startEpoch === 0 ? 1 : startEpoch
      this.gate.openAdmission(targetEpoch)
      this.state = 'online'
      return this.getSnapshot()
    }

    if (wasOnline || this.gate.isOpen()) {
      this.invalidateEpochForState(result.status)
    } else {
      this.state = result.status
    }
    return this.getSnapshot()
  }

  /** Immediately mark volume absent (e.g. ENODEV/ENOENT observed) and bump epoch synchronously. */
  markDeparted(reason = 'External volume became unavailable.'): RemovablePoolMonitorSnapshot {
    this.lastProbe = { status: 'absent', reason }
    if (this.state === 'online' || this.gate.isOpen()) {
      this.invalidateEpochForState('absent')
    } else {
      this.state = 'absent'
    }
    return this.getSnapshot()
  }

  /** Transition online -> draining -> unmounting -> absent while waiting out in-flight leases. */
  async beginDrainAndUnmount(options?: {
    timeoutMs?: number
    unmount?: () => Promise<void>
  }): Promise<{ drained: boolean; mountEpoch: number }> {
    const previousEpoch = this.gate.getEpoch()
    this.state = 'draining'
    const { epoch, drained } = await this.gate.drain({ timeoutMs: options?.timeoutMs })
    invalidateExternalMountSnapshotsForEpoch(previousEpoch)
    this.onEpochInvalidated?.(epoch, 'draining')
    if (!drained) {
      return { drained: false, mountEpoch: this.gate.getEpoch() }
    }
    this.state = 'unmounting'
    try {
      await options?.unmount?.()
    } finally {
      const absentEpoch = this.gate.finishDrainToAbsent()
      invalidateExternalMountSnapshotsForEpoch(epoch)
      this.state = 'absent'
      this.onEpochInvalidated?.(absentEpoch, 'absent')
    }
    return { drained: true, mountEpoch: this.gate.getEpoch() }
  }

  /** Subscribe to `/Volumes` and silent-remount events via path-availability-watch.ts. */
  startWatching(): () => void {
    if (this.stopWatch || this.disposed) {
      return () => {}
    }
    const stop = watchForPathAvailability(
      this.rootPath,
      () => {
        if (!this.disposed) {
          void this.probe()
        }
      },
      (stats) => stats.isDirectory()
    )
    this.stopWatch = stop
    return () => {
      if (this.stopWatch === stop) {
        this.stopWatch = null
      }
      stop()
    }
  }

  dispose(): void {
    this.disposed = true
    this.followUpProbeRequested = false
    this.stopWatch?.()
    this.stopWatch = null
    if (this.state === 'online' || this.gate.isOpen()) {
      this.invalidateEpochForState('absent')
    }
  }
}
