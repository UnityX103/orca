import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type { Repo } from '../../../shared/repository/repo-types'
import type { ExternalRecycleWorktreeBinding } from '../../../shared/worktree/meta-types'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { worktreeRecycleSettings } from '../../../shared/worktree/recycle/worktree-recycle-types'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { bumpWorktreeScanGeneration } from '../../git/worktrees/catalog/worktree-scan-cache'
import {
  getRemovableVolumeAdmissionGate,
  runWithRemovablePoolLockStage,
  type VolumeAdmissionLease
} from './removable-pool-admission'
import { formatRemovablePoolLockReason, inspectRemovableWorktreeLock } from './removable-pool-lock'
import {
  pinRemovableRecycleCheckout,
  verifyRemovableRecycleCheckout
} from './removable-pool-checkout-proof'
import {
  externalEntryDomainKey,
  getExternalEntryMountSnapshot,
  readExternalRecycleEntries,
  setExternalEntryMountSnapshot,
  withExternalRecycleJournal,
  writeExternalRecycleEntry,
  type ExternalRecycleEntry,
  type ExternalRecycleScope
} from './worktree-recycle-external-journal'
import { readRecycleGitPaths, recycleGit, resolveRecycleCommit } from './worktree-recycle-git'
import { buildRecyclePlan } from './worktree-recycle-manifest'
import { recycleAuditScope } from './worktree-recycle-pool-state'
import type { RecycledCheckoutClaim } from './worktree-recycle-claim'

export type ExternalRecycledCheckoutClaim = RecycledCheckoutClaim & {
  readonly poolKey: `external:${string}`
  readonly poolId: string
  readonly slotId: string
  readonly externalBinding: ExternalRecycleWorktreeBinding
}

function assertExternalLeaseValid(lease: VolumeAdmissionLease): void {
  if (!lease.isValid()) {
    throw new Error(
      `External APFS volume lease for epoch ${lease.epoch} was invalidated before completion.`
    )
  }
}

async function quarantineExternalEntry(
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

export function selectIdleExternalRecycleEntries(
  directory: string,
  scope: ExternalRecycleScope
): ExternalRecycleEntry[] {
  const targetDomain = externalEntryDomainKey(directory, scope)
  return readExternalRecycleEntries(directory).filter(
    (entry) =>
      entry.phase === 'idle' && externalEntryDomainKey(directory, entry.scope) === targetDomain
  )
}

/**
 * Reserve an idle external APFS slot under volume admission + journal serialization:
 * `idle -> reserved -> claiming -> publishing -> active`.
 * Permanent `orca:removable:<poolId>:<slotId>` lock stays untouched across publish!
 */
export async function reserveExternalRecycledCheckout(args: {
  directory: string
  scope: ExternalRecycleScope
  repo: Repo
  branch: string
  baseRef: string
  mountEpoch: number
  ownerToken: string
  configRevision?: number
  canClaim: (path: string, physicalPath: string) => boolean
  releasePath?: () => void
  assertUnused: (path: string) => Promise<void>
  isReservedPath?: (path: string, aliasPath?: string) => boolean
  hasActiveMetaAtPath?: (path: string, aliasPath?: string) => boolean | Promise<boolean>
}): Promise<ExternalRecycledCheckoutClaim | undefined> {
  const settings = worktreeRecycleSettings(args.repo.worktreeRecycle)
  const external = settings.externalPool
  if (!settings.enabled || !external?.enabled || external.idleLimit < 1) {
    return undefined
  }
  const operationId = randomUUID()
  const gate = getRemovableVolumeAdmissionGate(args.scope.volumeUuid)
  const lease = gate.acquireLease(args.mountEpoch, operationId)

  let handedOff = false
  try {
    return await runWithRemovablePoolLockStage('volume-admission', () =>
      withExternalRecycleJournal(args.directory, async () => {
        assertExternalLeaseValid(lease)
        const entries = selectIdleExternalRecycleEntries(args.directory, args.scope)
        if (entries.length === 0) {
          return undefined
        }
        const commit = await resolveRecycleCommit(args.scope.repoPath, args.baseRef)
        for (const entry of entries) {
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
              const verified = await verifyRemovableRecycleCheckout({
                repoPath: entry.scope.repoPath,
                rootPath: entry.scope.root,
                checkoutPath: entry.checkout.path,
                adminPath: entry.checkout.admin,
                volumeUuid: args.scope.volumeUuid,
                expectedVolumeUuid: entry.scope.volumeUuid,
                ownerToken: args.ownerToken,
                expectedOwnerToken: args.ownerToken,
                expectedRootFileId: entry.checkout.rootFileId,
                expectedRootBirthNs: entry.checkout.rootBirthNs,
                expectedProof: entry.stableProof,
                expectedGit: { detached: true, allowedHeads: [entry.baseCommit] },
                mountEpoch: args.mountEpoch,
                previousDevSnapshot: getExternalEntryMountSnapshot(entry.id)?.dev
              })
              setExternalEntryMountSnapshot(entry.id, {
                mountEpoch: verified.mountEpoch,
                dev: verified.dev,
                observedAt: Date.now()
              })
            } catch (error) {
              await quarantineExternalEntry(args.directory, entry, error)
              continue
            }
            try {
              await args.assertUnused(entry.checkout.path)
              await buildRecyclePlan(
                await recycleAuditScope(args.repo, entry.checkout.physicalPath),
                { keep: entry.keep, clean: [], declared: entry.declared },
                await readRecycleGitPaths(
                  {
                    path: entry.checkout.path,
                    physicalPath: entry.checkout.physicalPath,
                    identity: `${entry.checkout.checkoutIno}:${entry.checkout.checkoutBirthNs}`,
                    rootIdentity: `${entry.checkout.rootFileId}:${entry.checkout.rootBirthNs}`,
                    admin: entry.checkout.admin,
                    adminIdentity: `${entry.checkout.adminIno}:${entry.checkout.adminBirthNs}`,
                    marker: entry.checkout.marker,
                    createdAt: entry.checkout.createdAt
                  },
                  commit
                )
              )
            } catch {
              continue
            }

            const claim = await createExternalClaim({
              directory: args.directory,
              original: entry,
              branch: args.branch,
              commit,
              operationId,
              configRevision: args.configRevision ?? entry.configRevision,
              ownerToken: args.ownerToken,
              lease,
              assertUnused: args.assertUnused
            })
            reserved = true
            handedOff = true
            return claim
          } finally {
            if (!reserved) {
              args.releasePath?.()
            }
          }
        }
        return undefined
      })
    )
  } finally {
    if (!handedOff) {
      lease.release()
    }
  }
}

async function createExternalClaim(args: {
  directory: string
  original: ExternalRecycleEntry
  branch: string
  commit: string
  operationId: string
  configRevision: number
  ownerToken: string
  lease: VolumeAdmissionLease
  assertUnused: (path: string) => Promise<void>
}): Promise<ExternalRecycledCheckoutClaim> {
  const { directory, original, branch, commit, operationId, lease, assertUnused } = args
  const { scope, checkout } = original
  const slotId = basename(checkout.path)
  const instanceId = randomUUID()
  let entry: ExternalRecycleEntry = {
    ...original,
    phase: 'reserved',
    operationId,
    configRevision: args.configRevision,
    nextInstanceId: instanceId,
    nextBranch: branch,
    nextBaseCommit: commit,
    targetBranch: `refs/heads/${branch}`,
    expectedOid: commit
  }
  await writeExternalRecycleEntry(directory, entry)

  const save = async (phase: ExternalRecycleEntry['phase']): Promise<void> => {
    const updated = { ...entry, phase }
    await writeExternalRecycleEntry(directory, updated)
    entry = updated
  }

  const verifyCheckedOut = async (): Promise<GitWorktreeInfo> => {
    assertExternalLeaseValid(lease)
    await verifyRemovableRecycleCheckout({
      repoPath: scope.repoPath,
      rootPath: scope.root,
      checkoutPath: checkout.path,
      adminPath: checkout.admin,
      volumeUuid: scope.volumeUuid,
      expectedVolumeUuid: scope.volumeUuid,
      ownerToken: args.ownerToken,
      expectedOwnerToken: args.ownerToken,
      expectedRootFileId: checkout.rootFileId,
      expectedRootBirthNs: checkout.rootBirthNs,
      expectedProof: entry.stableProof,
      expectedGit: { branch: `refs/heads/${branch}`, allowedHeads: [commit] },
      mountEpoch: lease.epoch,
      previousDevSnapshot: getExternalEntryMountSnapshot(entry.id)?.dev
    })
    const row = (await readWorktreeList(scope.repoPath)).find((git) =>
      areWorktreePathsEqual(git.path, checkout.path)
    )
    if (!row || row.branch !== `refs/heads/${branch}` || row.head !== commit) {
      throw new Error(`Reserved external checkout changed: ${checkout.path}`)
    }
    return row
  }

  const externalBinding: ExternalRecycleWorktreeBinding = {
    poolId: scope.poolId,
    slotId,
    stableProof: entry.stableProof,
    lastKnownBranch: `refs/heads/${branch}`,
    lastKnownHead: commit
  }

  return {
    poolKey: `external:${scope.poolId}`,
    poolId: scope.poolId,
    slotId,
    path: checkout.path,
    instanceId,
    externalBinding,
    checkout: () =>
      runWithRemovablePoolLockStage('volume-admission', () =>
        withExternalRecycleJournal(directory, async () => {
          assertExternalLeaseValid(lease)
          if (entry.phase !== 'reserved') {
            throw new Error('This external recycle reservation has already been used.')
          }
          await assertUnused(checkout.path)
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
          return verifyCheckedOut()
        })
      ),
    publish: (flushMetadata) =>
      runWithRemovablePoolLockStage('volume-admission', () =>
        withExternalRecycleJournal(directory, async () => {
          assertExternalLeaseValid(lease)
          if (entry.phase !== 'claiming') {
            throw new Error(
              'The external recycle reservation has no checked-out branch to publish.'
            )
          }
          await verifyCheckedOut()
          await save('publishing')
          await flushMetadata()
          // Permanent lock stays intact on publish (`orca:removable:<poolId>:<slotId>`).
          const lock = await inspectRemovableWorktreeLock(checkout.admin, entry.lockReason)
          if (lock.status !== 'owned') {
            throw new Error(`External permanent lock changed during publish (${lock.status}).`)
          }
          await save('active')
          bumpWorktreeScanGeneration(scope.repoPath)
        })
      ),
    recordReuseLog: () => {},
    finish: async () => {
      try {
        await runWithRemovablePoolLockStage('volume-admission', () =>
          withExternalRecycleJournal(directory, async () => {
            if (entry.phase === 'reserved') {
              await writeExternalRecycleEntry(directory, original)
            } else if (entry.phase !== 'active') {
              await quarantineExternalEntry(
                directory,
                entry,
                new Error('Creation stopped before publishing the external workspace.')
              )
            }
            bumpWorktreeScanGeneration(scope.repoPath)
          })
        )
      } finally {
        lease.release()
      }
    }
  }
}

/**
 * Record a freshly expanded external APFS checkout (`creating -> publishing -> active`)
 * after atomic `git worktree add --lock --reason`.
 */
export async function recordExternalCreatedWorktree(args: {
  directory: string
  scope: ExternalRecycleScope
  checkoutPath: string
  branchName: string
  slotId: string
  instanceId: string
  mountEpoch: number
  configRevision: number
  operationId?: string
  flushMetadata: (binding: ExternalRecycleWorktreeBinding) => Promise<void>
}): Promise<{ entry: ExternalRecycleEntry; binding: ExternalRecycleWorktreeBinding }> {
  const lockReason = formatRemovablePoolLockReason(args.scope.poolId, args.slotId)
  const { checkout, git } = await pinRemovableRecycleCheckout({
    repoPath: args.scope.repoPath,
    rootPath: args.scope.root,
    checkoutPath: args.checkoutPath,
    expectedLockReason: lockReason
  })
  const entryId = randomUUID()
  const baseEntry: ExternalRecycleEntry = {
    hostId: 'local',
    scope: args.scope,
    checkout: {
      path: checkout.path,
      physicalPath: checkout.physicalPath,
      rootFileId: checkout.rootFileId,
      rootBirthNs: checkout.rootBirthNs,
      checkoutIno: checkout.stableProof.checkoutIno,
      checkoutBirthNs: checkout.stableProof.checkoutBirthNs,
      admin: checkout.admin,
      adminIno: checkout.stableProof.adminIno,
      adminBirthNs: checkout.stableProof.adminBirthNs,
      marker: checkout.stableProof.marker,
      createdAt: checkout.createdAt
    },
    id: entryId,
    generation: 1,
    instanceId: args.instanceId,
    nextInstanceId: args.instanceId,
    branch: git.branch || `refs/heads/${args.branchName}`,
    baseCommit: git.head,
    keep: [],
    phase: 'publishing',
    operationId: args.operationId ?? randomUUID(),
    configRevision: args.configRevision,
    lockReason,
    stableProof: checkout.stableProof,
    targetBranch: git.branch || `refs/heads/${args.branchName}`,
    expectedOid: git.head
  }
  const binding: ExternalRecycleWorktreeBinding = {
    poolId: args.scope.poolId,
    slotId: args.slotId,
    stableProof: checkout.stableProof,
    lastKnownBranch: baseEntry.branch,
    lastKnownHead: git.head
  }

  await withExternalRecycleJournal(args.directory, async () => {
    await writeExternalRecycleEntry(args.directory, baseEntry)
    await args.flushMetadata(binding)
    await writeExternalRecycleEntry(args.directory, { ...baseEntry, phase: 'active' })
    setExternalEntryMountSnapshot(entryId, {
      mountEpoch: args.mountEpoch,
      dev: checkout.currentDev,
      observedAt: Date.now()
    })
  })
  return { entry: { ...baseEntry, phase: 'active' }, binding }
}
