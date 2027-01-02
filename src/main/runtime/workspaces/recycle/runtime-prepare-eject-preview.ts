import { randomBytes, randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { composeWorktreeId, splitWorktreeId } from '../../../../shared/worktree/id'
import {
  PrepareEjectError,
  type PrepareEjectOccupyingProcess,
  type PrepareEjectPoolSummary,
  type PrepareEjectPreviewRequest,
  type PrepareEjectPreviewResult,
  type PrepareEjectWorkspacePreview
} from '../../../../shared/worktree/recycle/worktree-prepare-eject-types'
import { readAllWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import {
  areWorktreePathsEqual,
  isWorktreePathDescendant
} from '../../../git/worktrees/catalog/worktree-path-comparison'
import {
  probeDiskutilVolumeInfo,
  type DiskutilVolumeInfo
} from '../../../workspaces/recycle/removable-pool-diskutil'
import { getRemovablePoolRuntimeState } from '../../../workspaces/recycle/removable-pool-runtime-state'
import {
  loadExternalRecycleJournal,
  readExternalRecycleEntries
} from '../../../workspaces/recycle/worktree-recycle-external-journal'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { findNativeRecycleRepo } from './runtime-recycle-configuration'
import {
  computeWorkspaceSnapshotDigest,
  findOtherMountedVolumesOnSameDisk,
  inspectWorkspaceGitReadOnly,
  isPathInsideMount,
  scanWholeVolumeOccupancy
} from './runtime-prepare-eject-helpers'

const PREPARE_EJECT_PLAN_TTL_MS = 5 * 60_000

export type StoredPrepareEjectPlan = {
  planId: string
  token: string
  subject: string
  volumeUuid: string
  mountPath: string
  diskIdentifier?: string
  mountEpoch: number
  expiresAt: number
  consumed: boolean
  pools: { repo: Repo; poolId: string; rootPath: string }[]
  workspacesById: Map<string, PrepareEjectWorkspacePreview>
}

export type PrepareEjectExecutorDeps = {
  store: RuntimeStore
  now?: () => number
  platform?: NodeJS.Platform
  probeVolume?: (mountPath: string) => Promise<DiskutilVolumeInfo | null>
  inspectGit?: typeof inspectWorkspaceGitReadOnly
  scanOccupancy?: (
    mountPath: string
  ) => Promise<{ processes: PrepareEjectOccupyingProcess[]; unknown: boolean }>
  unmountVolume?: (mountPath: string) => Promise<{ ok: true } | { ok: false; reason: string }>
  findSiblingMountedVolumes?: (
    diskIdentifier: string | undefined,
    mountPath: string
  ) => Promise<{ otherMountedVolumePaths: string[]; verified: boolean }>
  hasOrchestrationHold?: (worktreeId: string) => boolean
  listUnsavedWindows?: (worktreeId: string) => Promise<string[]>
  releaseVolumeHandles?: (mountPath: string, worktreePaths: readonly string[]) => Promise<void>
  restoreVolumeHandles?: (mountPath: string) => Promise<void>
  recycleWorkspace?: (args: {
    repoId: string
    worktreeId: string
    instanceId: string
    approvedRuleHash?: string
    expectedRuleHash: string
  }) => Promise<void>
  commitWorktree?: (
    worktreePath: string,
    message: string
  ) => Promise<{ success: boolean; error?: string }>
  pushBranch?: (args: { worktreePath: string; remote: string; branchRef: string }) => Promise<void>
  stopFsMonitor?: (worktreePath: string) => Promise<void>
}

export const activePrepareEjectPlans = new Map<string, StoredPrepareEjectPlan>()

export function clearPrepareEjectPlansForTests(): void {
  activePrepareEjectPlans.clear()
}

function resolveTargetVolumeRepos(
  store: RuntimeStore,
  repoId: string
): {
  anchorRepo: Repo
  volumeUuid: string
  mountPath: string
  pools: { repo: Repo; poolId: string; rootPath: string; idleLimit: number }[]
} {
  const anchorRepo = findNativeRecycleRepo(store, repoId)
  const anchorExt = anchorRepo?.worktreeRecycle?.externalPool
  if (!anchorRepo || !anchorExt) {
    throw new PrepareEjectError(
      'prepare_eject_blocked',
      'The selected repository has no bound external APFS pool.'
    )
  }
  const volumeUuid = anchorExt.volumeUuid.toUpperCase()
  const pools: { repo: Repo; poolId: string; rootPath: string; idleLimit: number }[] = []
  for (const repo of store.getRepos()) {
    if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    const ext = repo.worktreeRecycle?.externalPool
    if (ext && ext.volumeUuid.toUpperCase() === volumeUuid) {
      pools.push({
        repo,
        poolId: ext.poolId,
        rootPath: ext.rootPath,
        idleLimit: ext.idleLimit
      })
    }
  }
  return { anchorRepo, volumeUuid, mountPath: anchorExt.mountPath, pools }
}

export async function previewPrepareEject(
  deps: PrepareEjectExecutorDeps,
  request: PrepareEjectPreviewRequest,
  subject = 'local-owner'
): Promise<PrepareEjectPreviewResult> {
  const now = deps.now?.() ?? Date.now()
  const platform = deps.platform ?? process.platform
  if (platform !== 'darwin') {
    throw new PrepareEjectError(
      'prepare_eject_blocked',
      'External APFS prepare-eject is supported only on macOS.'
    )
  }
  const directory = deps.store.getProfileStorageDirectory?.()
  if (directory) {
    await loadExternalRecycleJournal(directory)
  }
  const { anchorRepo, volumeUuid, mountPath, pools } = resolveTargetVolumeRepos(
    deps.store,
    request.repoId
  )
  const runtimeState = getRemovablePoolRuntimeState(
    anchorRepo.id,
    anchorRepo.worktreeRecycle!.externalPool!.poolId
  )
  const state = runtimeState?.state ?? 'unknown'
  const mountEpoch = runtimeState?.mountEpoch ?? 0
  if (state !== 'online') {
    throw new PrepareEjectError(
      'external_volume_offline',
      `External volume (${mountPath}) is currently ${state}; cannot prepare eject.`,
      { volumeUuid, state, mountEpoch }
    )
  }

  const probe = deps.probeVolume ?? probeDiskutilVolumeInfo
  const diskInfo = await probe(mountPath).catch(() => null)
  const findSiblings = deps.findSiblingMountedVolumes ?? findOtherMountedVolumesOnSameDisk
  const siblingCheck = await findSiblings(diskInfo?.deviceIdentifier, mountPath)
  const scanOcc =
    deps.scanOccupancy ?? ((target: string) => scanWholeVolumeOccupancy(target, platform))
  const wholeVolumeOcc = await scanOcc(mountPath)
  const inspectGit = deps.inspectGit ?? inspectWorkspaceGitReadOnly
  const entries = directory ? readExternalRecycleEntries(directory) : []

  const poolSummaries: PrepareEjectPoolSummary[] = []
  const workspaces: PrepareEjectWorkspacePreview[] = []
  const warnings: string[] = []
  const callerCwdOnTargetVolume = isPathInsideMount(request.callerCwd, mountPath)
  if (callerCwdOnTargetVolume) {
    warnings.push(
      `The calling shell working directory (${request.callerCwd}) is inside ${mountPath}; change directory outside the volume before applying eject.`
    )
  }
  if (siblingCheck.otherMountedVolumePaths.length > 0) {
    warnings.push(
      `Other APFS volumes on the same physical disk remain mounted: ${siblingCheck.otherMountedVolumePaths.join(', ')}. Unmounting this volume alone does not make the whole disk safe to unplug.`
    )
  }

  for (const pool of pools) {
    const poolEntries = entries.filter(
      (row) =>
        row.scope.repoId === pool.repo.id &&
        row.scope.poolId === pool.poolId &&
        row.phase !== 'evicted'
    )
    const idleCount = poolEntries.filter((row) => row.phase === 'idle').length
    const activeEntries = poolEntries.filter((row) => row.phase === 'active')
    const pendingCount = poolEntries.filter(
      (row) => row.phase !== 'idle' && row.phase !== 'active'
    ).length
    poolSummaries.push({
      repoId: pool.repo.id,
      repoDisplayName: pool.repo.displayName,
      poolId: pool.poolId,
      rootPath: pool.rootPath,
      idleLimit: pool.idleLimit,
      idleCount,
      activeCount: activeEntries.length,
      pendingCount
    })

    const metas = readAllWorktreeMetaForHost(deps.store, LOCAL_EXECUTION_HOST_ID, pool.repo.id)
    const seenPaths = new Set<string>()
    const activeTargets: {
      worktreeId: string
      path: string
      instanceId?: string
      displayName: string
      pushTarget?: string
    }[] = []

    for (const [worktreeId, meta] of Object.entries(metas)) {
      const parsed = splitWorktreeId(worktreeId)
      if (!parsed || meta.archivedCheckout) {
        continue
      }
      if (
        meta.externalRecycleBinding?.poolId === pool.poolId ||
        areWorktreePathsEqual(parsed.worktreePath, pool.rootPath) ||
        isWorktreePathDescendant(parsed.worktreePath, pool.rootPath)
      ) {
        seenPaths.add(parsed.worktreePath)
        activeTargets.push({
          worktreeId,
          path: parsed.worktreePath,
          instanceId: meta.instanceId,
          displayName: meta.displayName || basename(parsed.worktreePath),
          pushTarget: meta.pushTarget
            ? `${meta.pushTarget.remoteName}/${meta.pushTarget.branchName}`
            : undefined
        })
      }
    }
    for (const row of activeEntries) {
      if (!seenPaths.has(row.checkout.path)) {
        const worktreeId = composeWorktreeId(pool.repo.id, row.checkout.path)
        activeTargets.push({
          worktreeId,
          path: row.checkout.path,
          instanceId: row.nextInstanceId ?? row.instanceId,
          displayName: basename(row.checkout.path)
        })
      }
    }

    for (const target of activeTargets) {
      const gitSnap = await inspectGit(target.path)
      const unsavedWindows = (await deps.listUnsavedWindows?.(target.worktreeId)) ?? []
      const orchestrationHold = deps.hasOrchestrationHold?.(target.worktreeId) ?? false
      const wsOcc = await scanOcc(target.path)
      const occupancyUnknown = wsOcc.unknown || wholeVolumeOcc.unknown
      const blockedReasons: string[] = []
      if (gitSnap.gitStatusUnknown) {
        blockedReasons.push('Git status could not be verified.')
      }
      if (gitSnap.conflicted) {
        blockedReasons.push('Merge/rebase conflicts are unresolved.')
      }
      if (gitSnap.gitOperationInProgress) {
        blockedReasons.push(`Git operation in progress: ${gitSnap.gitOperationInProgress}.`)
      }
      if (unsavedWindows.length > 0) {
        blockedReasons.push(`Unsaved buffers in: ${unsavedWindows.join(', ')}.`)
      }
      if (orchestrationHold) {
        blockedReasons.push('Active bot/automation orchestration hold is open.')
      }
      if (occupancyUnknown) {
        blockedReasons.push('Host process occupancy could not be completely verified.')
      } else if (wsOcc.processes.length > 0) {
        blockedReasons.push(
          `Busy processes: ${wsOcc.processes.map((p) => `${p.name}(${p.pid})`).join(', ')}.`
        )
      }
      const hasPushRemote = Boolean(target.pushTarget || gitSnap.upstream)
      const diverged = (gitSnap.behindCount ?? 0) > 0
      const canMarkDoneRecycle =
        !gitSnap.gitStatusUnknown &&
        !gitSnap.conflicted &&
        !gitSnap.gitOperationInProgress &&
        unsavedWindows.length === 0 &&
        !orchestrationHold &&
        !occupancyUnknown &&
        wsOcc.processes.length === 0 &&
        Boolean(target.instanceId)
      const canCommitAndPush =
        !gitSnap.gitStatusUnknown &&
        !gitSnap.conflicted &&
        !gitSnap.gitOperationInProgress &&
        unsavedWindows.length === 0 &&
        Boolean(gitSnap.branch) &&
        hasPushRemote &&
        !diverged
      const snapshotDigest = computeWorkspaceSnapshotDigest({
        worktreeId: target.worktreeId,
        instanceId: target.instanceId,
        branch: gitSnap.branch,
        head: gitSnap.head,
        pushTarget: target.pushTarget ?? gitSnap.upstream,
        stagedFiles: gitSnap.stagedFiles,
        unstagedFiles: gitSnap.unstagedFiles,
        untrackedFiles: gitSnap.untrackedFiles,
        conflicted: gitSnap.conflicted,
        gitOperationInProgress: gitSnap.gitOperationInProgress
      })
      workspaces.push({
        worktreeId: target.worktreeId,
        repoId: pool.repo.id,
        repoDisplayName: pool.repo.displayName,
        displayName: target.displayName,
        poolId: pool.poolId,
        slotId: basename(target.path),
        path: target.path,
        instanceId: target.instanceId,
        branch: gitSnap.branch,
        head: gitSnap.head,
        upstream: gitSnap.upstream,
        pushTarget: target.pushTarget ?? gitSnap.upstream,
        aheadCount: gitSnap.aheadCount,
        behindCount: gitSnap.behindCount,
        stagedFiles: gitSnap.stagedFiles,
        unstagedFiles: gitSnap.unstagedFiles,
        untrackedFiles: gitSnap.untrackedFiles,
        ignoredCachePaths: gitSnap.ignoredCachePaths,
        conflicted: gitSnap.conflicted,
        gitOperationInProgress: gitSnap.gitOperationInProgress,
        unsavedWindows,
        occupyingProcesses: wsOcc.processes,
        occupancyUnknown,
        orchestrationHold,
        gitStatusUnknown: gitSnap.gitStatusUnknown,
        defaultAction: 'keep-offline',
        canMarkDoneRecycle,
        canCommitAndPush,
        blockedReasons,
        snapshotDigest
      })
    }
  }

  const planId = randomUUID()
  const token = randomBytes(24).toString('hex')
  const expiresAt = now + PREPARE_EJECT_PLAN_TTL_MS
  activePrepareEjectPlans.set(planId, {
    planId,
    token,
    subject,
    volumeUuid,
    mountPath,
    diskIdentifier: diskInfo?.deviceIdentifier,
    mountEpoch,
    expiresAt,
    consumed: false,
    pools: pools.map(({ repo, poolId, rootPath }) => ({ repo, poolId, rootPath })),
    workspacesById: new Map(workspaces.map((ws) => [ws.worktreeId, ws]))
  })

  return {
    mode: 'preview',
    planId,
    token,
    expiresAt,
    mountEpoch,
    volume: {
      volumeUuid,
      volumeName: diskInfo?.volumeName,
      mountPath,
      diskIdentifier: diskInfo?.deviceIdentifier,
      hasOtherMountedVolumesOnSameDisk: siblingCheck.otherMountedVolumePaths.length > 0,
      otherMountedVolumePaths: siblingCheck.otherMountedVolumePaths,
      state,
      mountEpoch
    },
    pools: poolSummaries,
    workspaces,
    warnings,
    callerCwdOnTargetVolume
  }
}
