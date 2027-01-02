import {
  PrepareEjectError,
  type PrepareEjectApplyRequest,
  type PrepareEjectApplyResult,
  type PrepareEjectCancelRequest,
  type PrepareEjectCancelResult,
  type PrepareEjectWorkspaceOutcome
} from '../../../../shared/worktree/recycle/worktree-prepare-eject-types'
import { commitChanges } from '../../../git/source-control/mutations/commit-changes'
import { getRemovableVolumeAdmissionGate } from '../../../workspaces/recycle/removable-pool-admission'
import {
  getRemovablePoolRuntimeState,
  setRemovablePoolRuntimeState
} from '../../../workspaces/recycle/removable-pool-runtime-state'
import { resolveRecycleRule } from '../../../workspaces/recycle/worktree-recycle-rule'
import { findNativeRecycleRepo } from './runtime-recycle-configuration'
import {
  computeWorkspaceSnapshotDigest,
  findOtherMountedVolumesOnSameDisk,
  inspectWorkspaceGitReadOnly,
  isPathInsideMount,
  pushBranchNormalNonForce,
  scanWholeVolumeOccupancy,
  stopWorktreeFsMonitorBestEffort,
  unmountMacVolumeNonForce
} from './runtime-prepare-eject-helpers'
import {
  activePrepareEjectPlans,
  clearPrepareEjectPlansForTests,
  previewPrepareEject,
  type PrepareEjectExecutorDeps
} from './runtime-prepare-eject-preview'
import { bindExternalPoolForRepo } from './runtime-external-recycle'

export {
  bindExternalPoolForRepo,
  clearPrepareEjectPlansForTests,
  previewPrepareEject,
  type PrepareEjectExecutorDeps
}

export async function applyPrepareEject(
  deps: PrepareEjectExecutorDeps,
  request: PrepareEjectApplyRequest,
  subject = 'local-owner'
): Promise<PrepareEjectApplyResult> {
  const now = deps.now?.() ?? Date.now()
  const platform = deps.platform ?? process.platform
  const plan = activePrepareEjectPlans.get(request.planId)
  if (!plan || plan.consumed || plan.token !== request.token || plan.subject !== subject) {
    throw new PrepareEjectError(
      'prepare_eject_stale',
      'Prepare-eject plan token is invalid or already used. Run preview again.'
    )
  }
  if (now > plan.expiresAt) {
    activePrepareEjectPlans.delete(plan.planId)
    throw new PrepareEjectError(
      'prepare_eject_stale',
      'Prepare-eject plan expired. Run preview again.'
    )
  }
  if (isPathInsideMount(request.callerCwd, plan.mountPath)) {
    throw new PrepareEjectError(
      'prepare_eject_blocked',
      `Your terminal working directory (${request.callerCwd}) is inside ${plan.mountPath}. Run "cd ~" and retry so Orca does not terminate your active shell.`,
      { callerCwdOnTargetVolume: true }
    )
  }

  const firstPool = plan.pools[0]
  const currentRuntime = firstPool
    ? getRemovablePoolRuntimeState(firstPool.repo.id, firstPool.poolId)
    : undefined
  if (
    !currentRuntime ||
    currentRuntime.state !== 'online' ||
    currentRuntime.mountEpoch !== plan.mountEpoch
  ) {
    activePrepareEjectPlans.delete(plan.planId)
    throw new PrepareEjectError(
      'prepare_eject_stale',
      'External volume state or mount epoch changed since preview. Run preview again.',
      { expectedEpoch: plan.mountEpoch, actualEpoch: currentRuntime?.mountEpoch ?? 0 }
    )
  }

  const selectionsById = new Map(request.selections.map((item) => [item.worktreeId, item]))
  for (const [worktreeId, ws] of plan.workspacesById) {
    const picked = selectionsById.get(worktreeId)
    const unsaved = (await deps.listUnsavedWindows?.(worktreeId)) ?? ws.unsavedWindows
    if (
      unsaved.length > 0 &&
      request.confirmedUnsavedBuffers !== true &&
      picked?.confirmUnsavedBuffers !== true
    ) {
      throw new PrepareEjectError(
        'prepare_eject_blocked',
        `Unsaved buffers exist in ${ws.displayName} (${unsaved.join(', ')}). Confirm or save them before ejecting.`,
        { worktreeId, unsavedWindows: unsaved }
      )
    }
  }

  plan.consumed = true
  activePrepareEjectPlans.delete(plan.planId)

  const inspectGit = deps.inspectGit ?? inspectWorkspaceGitReadOnly
  const commitFn = deps.commitWorktree ?? commitChanges
  const pushFn = deps.pushBranch ?? pushBranchNormalNonForce
  const stopFsMonitor = deps.stopFsMonitor ?? stopWorktreeFsMonitorBestEffort
  const scanOcc =
    deps.scanOccupancy ?? ((target: string) => scanWholeVolumeOccupancy(target, platform))
  const unmountFn = deps.unmountVolume ?? unmountMacVolumeNonForce
  const findSiblings = deps.findSiblingMountedVolumes ?? findOtherMountedVolumesOnSameDisk

  const gate = getRemovableVolumeAdmissionGate(plan.volumeUuid)
  const drainResult = await gate.drain({ timeoutMs: 10_000 })
  for (const pool of plan.pools) {
    setRemovablePoolRuntimeState({
      repoId: pool.repo.id,
      repoPath: pool.repo.path,
      poolId: pool.poolId,
      volumeUuid: plan.volumeUuid,
      mountPath: plan.mountPath,
      rootPath: pool.rootPath,
      state: 'draining',
      mountEpoch: drainResult.epoch,
      ownerToken: currentRuntime.ownerToken
    })
  }

  const restoreToOnline = async (): Promise<boolean> => {
    let restored = false
    try {
      await deps.restoreVolumeHandles?.(plan.mountPath)
      restored = true
    } catch {
      restored = false
    }
    const reopenedEpoch = gate.openAdmission(drainResult.epoch + 1)
    for (const pool of plan.pools) {
      setRemovablePoolRuntimeState({
        repoId: pool.repo.id,
        repoPath: pool.repo.path,
        poolId: pool.poolId,
        volumeUuid: plan.volumeUuid,
        mountPath: plan.mountPath,
        rootPath: pool.rootPath,
        state: 'online',
        mountEpoch: reopenedEpoch,
        ownerToken: currentRuntime.ownerToken
      })
    }
    return restored
  }

  if (!drainResult.drained) {
    const restoredSubscriptions = await restoreToOnline()
    return {
      mode: 'apply',
      planId: plan.planId,
      volumeUnmounted: false,
      safeToUnplugWholeDisk: false,
      otherMountedVolumesOnSameDisk: [],
      outcomes: [],
      busyProcesses: [],
      occupancyUnknown: false,
      blockers: ['Timed out waiting for in-flight external pool operations to finish.'],
      restoredSubscriptions
    }
  }

  const outcomes: PrepareEjectWorkspaceOutcome[] = []
  const blockers: string[] = []

  for (const [worktreeId, preview] of plan.workspacesById) {
    const selection = selectionsById.get(worktreeId)
    const action = selection?.action ?? 'keep-offline'
    if (action === 'keep-offline') {
      outcomes.push({ worktreeId, action, status: 'kept-offline' })
      continue
    }

    const liveGit = await inspectGit(preview.path)
    const liveDigest = computeWorkspaceSnapshotDigest({
      worktreeId,
      instanceId: preview.instanceId,
      branch: liveGit.branch,
      head: liveGit.head,
      pushTarget: preview.pushTarget,
      stagedFiles: liveGit.stagedFiles,
      unstagedFiles: liveGit.unstagedFiles,
      untrackedFiles: liveGit.untrackedFiles,
      conflicted: liveGit.conflicted,
      gitOperationInProgress: liveGit.gitOperationInProgress
    })
    if (!selection?.retryPushOnly && liveDigest !== preview.snapshotDigest) {
      const reason = `Workspace ${preview.displayName} changed since preview; skipped ${action}.`
      blockers.push(reason)
      outcomes.push({ worktreeId, action, status: 'blocked', reason })
      continue
    }

    if (action === 'mark-done-recycle') {
      const hold = deps.hasOrchestrationHold?.(worktreeId) ?? false
      if (!preview.canMarkDoneRecycle || !preview.instanceId || hold) {
        const reason = hold
          ? `Workspace ${preview.displayName} has an active orchestration hold.`
          : `Workspace ${preview.displayName} is not eligible for recycle.`
        blockers.push(reason)
        outcomes.push({ worktreeId, action, status: 'blocked', reason })
        continue
      }
      try {
        const repo = findNativeRecycleRepo(deps.store, preview.repoId)
        const rule = repo ? await resolveRecycleRule(repo) : null
        const expectedRuleHash = selection?.expectedRuleHash ?? rule?.hash
        if (!expectedRuleHash || !deps.recycleWorkspace) {
          throw new Error('Recycle rule or recycle executor is unavailable.')
        }
        await deps.recycleWorkspace({
          repoId: preview.repoId,
          worktreeId,
          instanceId: preview.instanceId,
          approvedRuleHash: selection?.approvedRuleHash,
          expectedRuleHash
        })
        outcomes.push({ worktreeId, action, status: 'recycled' })
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        blockers.push(reason)
        outcomes.push({ worktreeId, action, status: 'failed', reason })
      }
      continue
    }

    if (!preview.canCommitAndPush || !preview.pushTarget) {
      const reason = `Workspace ${preview.displayName} cannot be safely committed/pushed (check upstream, conflicts, or divergence).`
      blockers.push(reason)
      outcomes.push({ worktreeId, action, status: 'blocked', reason })
      continue
    }
    const remoteName = preview.pushTarget.split('/')[0] || 'origin'
    let committedOid: string | undefined = liveGit.head
    if (!selection?.retryPushOnly) {
      if (liveGit.stagedFiles.length === 0) {
        const reason = `Workspace ${preview.displayName} has no staged changes to commit (never runs git add -A implicitly).`
        blockers.push(reason)
        outcomes.push({ worktreeId, action, status: 'blocked', reason })
        continue
      }
      const message = selection?.commitMessage?.trim()
      if (!message) {
        const reason = `A commit message is required for ${preview.displayName}.`
        blockers.push(reason)
        outcomes.push({ worktreeId, action, status: 'blocked', reason })
        continue
      }
      const commitOutcome = await commitFn(preview.path, message)
      if (!commitOutcome.success) {
        const reason = commitOutcome.error || 'Commit failed.'
        blockers.push(reason)
        outcomes.push({ worktreeId, action, status: 'failed', reason })
        continue
      }
      const afterCommit = await inspectGit(preview.path)
      committedOid = afterCommit.head || committedOid
    }

    try {
      await pushFn({ worktreePath: preview.path, remote: remoteName, branchRef: liveGit.branch })
      outcomes.push({
        worktreeId,
        action,
        status: 'committed-and-pushed',
        commitOid: committedOid
      })
    } catch (error) {
      const pushError = error instanceof Error ? error.message : String(error)
      blockers.push(`Push failed for ${preview.displayName}: ${pushError}`)
      outcomes.push({
        worktreeId,
        action,
        status: 'committed-push-failed',
        commitOid: committedOid,
        pushError,
        retryPushOnly: true
      })
    }
  }

  const allWorktreePaths = [...plan.workspacesById.values()].map((ws) => ws.path)
  await deps.releaseVolumeHandles?.(plan.mountPath, allWorktreePaths)
  await Promise.all(allWorktreePaths.map((wtPath) => stopFsMonitor(wtPath)))

  const finalOcc = await scanOcc(plan.mountPath)
  if (finalOcc.unknown || finalOcc.processes.length > 0 || blockers.length > 0) {
    if (finalOcc.unknown) {
      blockers.push('Volume process occupancy could not be verified; refusing unmount.')
    } else if (finalOcc.processes.length > 0) {
      blockers.push(
        `Volume still busy: ${finalOcc.processes.map((p) => `${p.name} (PID ${p.pid})`).join(', ')}.`
      )
    }
    const restoredSubscriptions = await restoreToOnline()
    return {
      mode: 'apply',
      planId: plan.planId,
      volumeUnmounted: false,
      safeToUnplugWholeDisk: false,
      otherMountedVolumesOnSameDisk: [],
      outcomes,
      busyProcesses: finalOcc.processes,
      occupancyUnknown: finalOcc.unknown,
      blockers,
      restoredSubscriptions
    }
  }

  const unmount = await unmountFn(plan.mountPath)
  if (!unmount.ok) {
    blockers.push(`diskutil unmount failed: ${unmount.reason}`)
    const restoredSubscriptions = await restoreToOnline()
    return {
      mode: 'apply',
      planId: plan.planId,
      volumeUnmounted: false,
      safeToUnplugWholeDisk: false,
      otherMountedVolumesOnSameDisk: [],
      outcomes,
      busyProcesses: [],
      occupancyUnknown: false,
      blockers,
      restoredSubscriptions
    }
  }

  const siblings = await findSiblings(plan.diskIdentifier, plan.mountPath)
  const absentEpoch = gate.finishDrainToAbsent()
  for (const pool of plan.pools) {
    setRemovablePoolRuntimeState({
      repoId: pool.repo.id,
      repoPath: pool.repo.path,
      poolId: pool.poolId,
      volumeUuid: plan.volumeUuid,
      mountPath: plan.mountPath,
      rootPath: pool.rootPath,
      state: 'absent',
      mountEpoch: absentEpoch,
      ownerToken: currentRuntime.ownerToken
    })
  }

  return {
    mode: 'apply',
    planId: plan.planId,
    volumeUnmounted: true,
    safeToUnplugWholeDisk: siblings.verified && siblings.otherMountedVolumePaths.length === 0,
    otherMountedVolumesOnSameDisk: siblings.otherMountedVolumePaths,
    outcomes,
    busyProcesses: [],
    occupancyUnknown: false,
    blockers: [],
    restoredSubscriptions: false
  }
}

export async function cancelPrepareEject(
  deps: Pick<PrepareEjectExecutorDeps, 'restoreVolumeHandles'>,
  request: PrepareEjectCancelRequest,
  subject = 'local-owner'
): Promise<PrepareEjectCancelResult> {
  const plan = activePrepareEjectPlans.get(request.planId)
  if (!plan || plan.subject !== subject) {
    return {
      mode: 'cancel',
      planId: request.planId,
      cancelled: false,
      restoredSubscriptions: false
    }
  }
  activePrepareEjectPlans.delete(request.planId)
  let restoredSubscriptions = false
  if (deps.restoreVolumeHandles) {
    await deps.restoreVolumeHandles(plan.mountPath).then(
      () => {
        restoredSubscriptions = true
      },
      () => {
        restoredSubscriptions = false
      }
    )
  }
  return { mode: 'cancel', planId: request.planId, cancelled: true, restoredSubscriptions }
}
