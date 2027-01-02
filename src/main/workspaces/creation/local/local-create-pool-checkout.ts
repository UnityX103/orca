import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { Worktree } from '#shared/worktree/types'
import { composeWorktreeId } from '#shared/worktree/id'
import { runOrcaWorktreeMutation } from '../../catalog/orca-worktree-mutation-echo'
import { addLocalWorktreeCheckout, type LocalWorktreeCheckout } from '../worktree-create-checkout'
import {
  materializeTaskFolderAroundAnchor,
  type MaterializedTaskFolder
} from '../worktree-create-task-folder'
import type { PreparationRearmHolder } from '../preparation/worktree-create-preparation'
import type { FrozenWorktreePoolPlacement } from '../worktree-pool-placement'
import { createdRecycleCheckoutProof } from '../../recycle/worktree-recycle-host'
import type { RecycledCheckoutClaim } from '../../recycle/worktree-recycle-claim'
import {
  recordExternalCreatedWorktree,
  type ExternalRecycledCheckoutClaim
} from '../../recycle/removable-pool-claim'
import { formatRemovablePoolLockReason } from '../../recycle/removable-pool-lock'
import { getRemovableVolumeAdmissionGate } from '../../recycle/removable-pool-admission'
import { emitLocalCreateProgress, type LocalWorktreeCreate } from './local-create-context'
import type { LocalCreateBase } from './local-create-base'
import { shouldRetireLocalCreateName, type LocalCreateName } from './local-create-name'
import { persistLocalCreate, type resolveLocalCreateSparseCheckout } from './local-create-metadata'
import type { resolveTaskFolderForCheckout } from '../../../runtime/workspaces/task-folder/task-folder-initial-commits'

function isExternalClaim(
  claim: RecycledCheckoutClaim | undefined
): claim is ExternalRecycledCheckoutClaim {
  return Boolean(claim && 'externalBinding' in claim)
}

export async function checkoutAndPersistLocalWorktree(args: {
  create: LocalWorktreeCreate
  effectiveCreate: LocalWorktreeCreate
  placement: FrozenWorktreePoolPlacement
  workspaceRoot: string
  worktreePath: string
  name: LocalCreateName
  base: LocalCreateBase
  sparse: ReturnType<typeof resolveLocalCreateSparseCheckout>
  taskFolderPlan: Awaited<ReturnType<typeof resolveTaskFolderForCheckout>>
  recycle: RecycledCheckoutClaim | undefined
  rearm: PreparationRearmHolder
  createdAt: number
}): Promise<{
  checkout: LocalWorktreeCheckout
  worktree: Worktree
  taskFolder: MaterializedTaskFolder | null
}> {
  const {
    create,
    effectiveCreate,
    placement,
    workspaceRoot,
    worktreePath,
    name,
    base,
    sparse,
    taskFolderPlan,
    recycle,
    rearm,
    createdAt
  } = args
  const { args: createArgs, repo, store, timing } = create

  if (recycle) {
    const created = await runOrcaWorktreeMutation(repo.id, () =>
      timing.time('git_worktree_add', () => recycle.checkout())
    )
    const checkout: LocalWorktreeCheckout = {
      created,
      addResult: {},
      configuredPushTarget: undefined,
      worktrees: [],
      listingComplete: false
    }
    const worktreeId = composeWorktreeId(repo.id, created.path)
    if (created.path !== worktreePath) {
      emitLocalCreateProgress(create, 'creating', { worktreeId })
    }
    const externalBinding = isExternalClaim(recycle) ? recycle.externalBinding : undefined
    const recycleCheckoutProof: WorktreeMeta['recycleCheckoutProof'] = externalBinding
      ? {
          directoryIdentity: `${externalBinding.stableProof.checkoutIno}:${externalBinding.stableProof.checkoutBirthNs}`,
          marker: externalBinding.stableProof.marker
        }
      : await createdRecycleCheckoutProof(repo, create.gitOptions, created.path, create.settings)
    const anchorCheckout = {
      repoPath: repo.path,
      checkoutPath: created.path,
      checkoutExistingBranch: name.checkoutExistingBranch,
      gitOptions: create.gitOptions
    }
    const worktree = await persistLocalCreate(effectiveCreate, {
      worktreeId,
      createdAt,
      checkout: created,
      name,
      base,
      pushTarget: undefined,
      sparse,
      taskFolder: null,
      anchorCheckout,
      instanceId: recycle.instanceId,
      recycleCheckoutProof,
      externalRecycleBinding: externalBinding
    })
    await recycle.publish(async () => {
      if (store.flushPendingOrThrowAsync) {
        await store.flushPendingOrThrowAsync()
      }
    })
    return { checkout, worktree, taskFolder: null }
  }

  if (placement.tier === 'external' && placement.poolId && placement.volumeUuid) {
    const slotId = basename(worktreePath)
    const lockReason = formatRemovablePoolLockReason(placement.poolId, slotId)
    const lease = getRemovableVolumeAdmissionGate(placement.volumeUuid).acquireLease(
      placement.epoch
    )
    try {
      const checkout = await addLocalWorktreeCheckout({
        repo,
        store,
        settings: create.settings,
        workspaceRoot,
        worktreePath,
        branchName: name.branchName,
        branchIntent: createArgs.branchIntent,
        checkoutExistingBranch: name.checkoutExistingBranch,
        baseBranch: base.baseBranch,
        remoteTrackingBase: base.remoteTrackingBase,
        verifiedBase: base.verifiedBase,
        sparseDirectories: sparse.directories,
        pushTarget: createArgs.pushTarget,
        generatedNameToRetire: shouldRetireLocalCreateName(create) ? name.sanitizedName : undefined,
        gitOptions: create.gitOptions,
        onCheckoutProgress: createArgs.creationId
          ? (progress) => emitLocalCreateProgress(create, 'creating', { checkout: progress })
          : undefined,
        allowPreparedCheckout: false,
        disableCowTemplate: true,
        lockReason,
        pathExists: async (path) => existsSync(path),
        rearm,
        timing
      })
      const { created } = checkout
      const worktreeId = composeWorktreeId(repo.id, created.path)
      const anchorCheckout = {
        repoPath: repo.path,
        checkoutPath: created.path,
        checkoutExistingBranch: name.checkoutExistingBranch,
        gitOptions: create.gitOptions
      }
      const instanceId = randomUUID()
      const directory = store.getProfileStorageDirectory?.()
      let worktree: Worktree
      if (directory) {
        let persistedWorktree: Worktree | undefined
        await recordExternalCreatedWorktree({
          directory,
          scope: {
            repoId: repo.id,
            repoPath: repo.path,
            poolId: placement.poolId,
            root: placement.root,
            volumeUuid: placement.volumeUuid
          },
          checkoutPath: created.path,
          branchName: name.branchName,
          slotId,
          instanceId,
          mountEpoch: placement.epoch,
          configRevision: placement.configRevision,
          operationId: lease.operationId,
          flushMetadata: async (binding) => {
            persistedWorktree = await persistLocalCreate(effectiveCreate, {
              worktreeId,
              createdAt,
              checkout: created,
              name,
              base,
              pushTarget: checkout.configuredPushTarget,
              sparse,
              taskFolder: null,
              anchorCheckout,
              instanceId,
              recycleCheckoutProof: {
                directoryIdentity: `${binding.stableProof.checkoutIno}:${binding.stableProof.checkoutBirthNs}`,
                marker: binding.stableProof.marker
              },
              externalRecycleBinding: binding
            })
            if (store.flushPendingOrThrowAsync) {
              await store.flushPendingOrThrowAsync()
            }
          }
        })
        worktree = persistedWorktree!
      } else {
        worktree = await persistLocalCreate(effectiveCreate, {
          worktreeId,
          createdAt,
          checkout: created,
          name,
          base,
          pushTarget: checkout.configuredPushTarget,
          sparse,
          taskFolder: null,
          anchorCheckout,
          instanceId
        })
      }
      return { checkout, worktree, taskFolder: null }
    } finally {
      lease.release()
    }
  }

  const checkout = await addLocalWorktreeCheckout({
    repo,
    store,
    settings: create.settings,
    workspaceRoot,
    worktreePath,
    branchName: name.branchName,
    branchIntent: createArgs.branchIntent,
    checkoutExistingBranch: name.checkoutExistingBranch,
    baseBranch: base.baseBranch,
    remoteTrackingBase: base.remoteTrackingBase,
    verifiedBase: base.verifiedBase,
    sparseDirectories: sparse.directories,
    pushTarget: createArgs.pushTarget,
    generatedNameToRetire: shouldRetireLocalCreateName(create) ? name.sanitizedName : undefined,
    gitOptions: create.gitOptions,
    onCheckoutProgress: createArgs.creationId
      ? (progress) => emitLocalCreateProgress(create, 'creating', { checkout: progress })
      : undefined,
    allowPreparedCheckout: placement.allowPreparation && !taskFolderPlan,
    disableCowTemplate: !placement.allowCowTemplate,
    pathExists: async (path) => existsSync(path),
    rearm,
    timing
  })
  const { created } = checkout
  const worktreeId = composeWorktreeId(repo.id, created.path)
  if (created.path !== worktreePath) {
    emitLocalCreateProgress(create, 'creating', { worktreeId })
  }
  const anchorCheckout = {
    repoPath: repo.path,
    checkoutPath: created.path,
    checkoutExistingBranch: name.checkoutExistingBranch,
    gitOptions: create.gitOptions
  }
  const taskFolder = taskFolderPlan
    ? await materializeTaskFolderAroundAnchor(anchorCheckout, {
        plan: taskFolderPlan,
        taskRootPath: name.worktreePath,
        branchName: name.branchName,
        refreshRemoteBase: create.settings.refreshLocalBaseRefOnWorktreeCreate,
        memberBaseBranches: createArgs.memberBaseBranches
      })
    : null
  const recycleCheckoutProof = taskFolder
    ? undefined
    : await createdRecycleCheckoutProof(repo, create.gitOptions, created.path, create.settings)
  const worktree = await persistLocalCreate(effectiveCreate, {
    worktreeId,
    createdAt,
    checkout: created,
    name,
    base,
    pushTarget: checkout.configuredPushTarget,
    sparse,
    taskFolder,
    anchorCheckout,
    recycleCheckoutProof
  })
  return { checkout, worktree, taskFolder }
}
