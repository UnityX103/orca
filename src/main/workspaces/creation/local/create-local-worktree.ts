import { existsSync } from 'node:fs'
import { join as joinPath } from 'node:path'
import { resolveTaskFolderForCheckout } from '../../../runtime/workspaces/task-folder/task-folder-initial-commits'
import { worktreeCreateGit } from '../../../git/worktrees/creation/worktree-create-git-executor'
import type { BroadcastableWindow } from '../../../host/full-window-broadcast-port'
import type { Store } from '../../../persistence/loading-store/store'
import type { Repo } from '#shared/repository/repo-types'
import type { CreateWorktreeResult } from '#shared/worktree/create-types'
import type { PreparationRearmHolder } from '../preparation/worktree-create-preparation'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { getEffectiveHooksAsync } from '../../../workspace-hooks/hooks'
import { shouldRunSetupForCreate } from '../../../workspace-hooks/effective-hook-config'
import { notifyWorktreesChanged } from '../../catalog/worktree-change-notifications'
import { extendOrcaWorktreeSettle } from '../../catalog/orca-worktree-mutation-echo'
import { computeWorkspaceRootAsync } from '../../paths/worktree-logic'
import { notifyLineageRepos } from '../../catalog/worktree-lineage-change-notification'
import { composeWorktreeId } from '#shared/worktree/id'
import { worktreeWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  createWorktreeCreateTimingRecorder,
  type WorktreeCreateTimingRecorder
} from '../worktree-create-timing'
import {
  allocateExternalFixedSlotName,
  resolveWorktreePoolPlacement
} from '../worktree-pool-placement'
import { materializeWorktreeContentPaths } from '../worktree-content-paths'
import {
  openWorktreeCreatePathClaim,
  type WorktreeCreatePathClaim
} from '../worktree-create-in-flight'
import {
  isReservedWorktreeCreatePath,
  reserveHostRecycledCheckout
} from '../../recycle/worktree-recycle-host'
import { checkoutAndPersistLocalWorktree } from './local-create-pool-checkout'
import {
  openLocalWorktreeCreate,
  localCreatePath,
  emitLocalCreateProgress,
  type LocalWorktreeCreateRequest
} from './local-create-context'
import { chooseLocalCreateBase, startLocalCreateBase } from './local-create-base'
import { settleLocalCreateBaseAndName } from './local-create-settlement'
import { resolveReusedBranch } from './local-create-reused-branch'
import { assertNoPendingRemovalOfLocalCreate, resolveLocalCreateName } from './local-create-name'
import {
  authorizeLocalCreateRoots,
  resolveLocalCreateSparseCheckout
} from './local-create-metadata'
import { prepareLocalCreateSetup } from './local-create-setup'
import { startLocalCreateTerminals } from './local-create-terminals'
import { buildLocalCreateResult } from './local-create-result'
import {
  assertAttachableParentWorkspace,
  assertCreatableCrossStoreParent,
  recordWorkspaceLineageForCreatedWorktree
} from './local-create-lineage'

type LocalCreateRun = {
  pathClaim: WorktreeCreatePathClaim
  poolPathClaim: WorktreeCreatePathClaim
  rearm: PreparationRearmHolder
  onWorkspaceCreated: ((worktreeId: string) => void) | undefined
}

// Desktop IPC flow only; the runtime has its own in runtime/workspaces/creation/runtime-local-worktree-create.ts.
export function createLocalWorktree(
  args: LocalWorktreeCreateRequest['args'],
  repo: Repo,
  store: Store,
  mainWindow: BroadcastableWindow | null,
  runtime: OrcaRuntimeService,
  timing: WorktreeCreateTimingRecorder = createWorktreeCreateTimingRecorder(),
  onWorkspaceCreated?: (worktreeId: string) => void
): Promise<CreateWorktreeResult> {
  // Always rearm consumed preparation, even if later copy, metadata or startup work fails.
  const rearm: PreparationRearmHolder = { fire: () => {} }
  const pathClaim = openWorktreeCreatePathClaim()
  const poolPathClaim = openWorktreeCreatePathClaim()
  return worktreeCreateGit
    .run(() =>
      performLocalWorktreeCreate(
        { args, repo, store, mainWindow, runtime, timing },
        { pathClaim, poolPathClaim, rearm, onWorkspaceCreated }
      )
    )
    .finally(() => {
      poolPathClaim.release()
      pathClaim.release()
      // Finish create timing before rearm so replacement preparation is not charged to this request.
      timing.finish()
      rearm.fire()
    })
}

async function performLocalWorktreeCreate(
  request: LocalWorktreeCreateRequest,
  { pathClaim, poolPathClaim, rearm, onWorkspaceCreated }: LocalCreateRun
): Promise<CreateWorktreeResult> {
  const { args, repo, store, runtime, timing } = request
  // Why: no await without a ref, so the common create keeps its synchronous probe start.
  if (args.crossStoreParent !== undefined) {
    await assertCreatableCrossStoreParent(runtime, args.crossStoreParent)
  }
  // A task id in the note names the parent here, as it does for every other create path.
  const noteLineage =
    args.comment && !args.parentWorkspace && !args.crossStoreParent
      ? await runtime.parts.projects
          .resolveLineageForWorktreeCreate({ comment: args.comment }, repo)
          .catch(() => undefined)
      : undefined
  const create = openLocalWorktreeCreate(request)

  const { username, branchSettings, chosenBase, taskFolderWorkspaceRoot } =
    await chooseLocalCreateBase(create)
  const startedBase = await startLocalCreateBase(create, chosenBase)
  const localWorkspaceRoot =
    taskFolderWorkspaceRoot ?? (await computeWorkspaceRootAsync(repo.path, create.pathSettings))

  // Hook validation is ref-independent and can overlap required tracking-base refresh.
  if ((await getEffectiveHooksAsync(repo))?.scripts.setup) {
    shouldRunSetupForCreate(repo, args.setupDecision)
  }
  const sparse = resolveLocalCreateSparseCheckout(create)
  const placement = resolveWorktreePoolPlacement({
    repo,
    localRoot: localWorkspaceRoot,
    localNest: create.pathSettings.nestWorkspaces,
    hostSettings: create.settings,
    wslDistro: create.gitOptions.wslDistro,
    branchIntent: args.branchIntent,
    multiMember: Boolean(taskFolderWorkspaceRoot),
    sparse: sparse.directories.length > 0,
    hasPushTarget: Boolean(args.pushTarget)
  })
  const workspaceRoot = placement.root
  const effectiveCreate = {
    ...create,
    pathSettings: { ...create.pathSettings, nestWorkspaces: placement.nest }
  }

  await assertNoPendingRemovalOfLocalCreate(
    effectiveCreate,
    username,
    branchSettings,
    workspaceRoot
  )
  const naming = {
    username,
    branchSettings,
    claimPath: (sanitizedName: string): string | null => {
      if (placement.tier === 'external' && placement.fixedSlotNaming) {
        try {
          return allocateExternalFixedSlotName({
            rootPath: workspaceRoot,
            directory: store.getProfileStorageDirectory?.(),
            repoId: repo.id,
            pathClaim,
            isReservedPath: (candidate) => isReservedWorktreeCreatePath(store, repo, candidate)
          }).slotPath
        } catch {
          return null
        }
      }
      const candidatePath = localCreatePath(effectiveCreate, workspaceRoot, sanitizedName)
      // Pending removals and archived workspaces still own paths Git may already have deleted.
      return !existsSync(candidatePath) &&
        !isReservedWorktreeCreatePath(store, repo, candidatePath) &&
        pathClaim.claim(candidatePath)
        ? candidatePath
        : null
    }
  }
  const reusedBranch = await resolveReusedBranch(effectiveCreate, startedBase.base, username)
  const startedName = await resolveLocalCreateName(effectiveCreate, {
    ...naming,
    base: startedBase.base,
    reusedBranch
  })
  const { base, name, staleBase } = await settleLocalCreateBaseAndName(
    effectiveCreate,
    startedBase,
    startedName,
    (settledBase) => {
      pathClaim.release()
      return resolveLocalCreateName(effectiveCreate, {
        ...naming,
        base: settledBase,
        reusedBranch: null
      })
    }
  )

  assertAttachableParentWorkspace(
    store,
    args.parentWorkspace,
    worktreeWorkspaceKey(composeWorktreeId(repo.id, name.worktreePath))
  )
  const { legacyFetch } = startedBase
  if (legacyFetch) {
    await timing.time('refresh_base_ref', async () => {
      await legacyFetch
    })
  }

  const taskFolderPlan = await resolveTaskFolderForCheckout(store, repo, args)
  const eligibleRecycle =
    placement.canReuse &&
    !taskFolderPlan &&
    sparse.directories.length === 0 &&
    !name.checkoutExistingBranch &&
    !args.pushTarget
  const recycle = await reserveHostRecycledCheckout({
    store,
    repo,
    root: workspaceRoot,
    options: create.gitOptions,
    branch: name.branchName,
    baseRef: base.remoteTrackingBase?.ref ?? base.baseBranch,
    branchIntent: args.branchIntent,
    supportedCreate: eligibleRecycle,
    placement,
    pathClaim: poolPathClaim
  })

  const worktreePath = taskFolderPlan
    ? joinPath(name.worktreePath, taskFolderPlan.anchor.segment)
    : (recycle?.path ?? name.worktreePath)
  // Why: the catalog watcher can publish the checkout mid-create; the renderer must not seed it a shell yet.
  emitLocalCreateProgress(create, 'creating', {
    worktreeId: composeWorktreeId(repo.id, worktreePath)
  })
  const createdAt = Date.now()
  let checkoutResult: Awaited<ReturnType<typeof checkoutAndPersistLocalWorktree>>
  try {
    checkoutResult = await checkoutAndPersistLocalWorktree({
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
    })
  } finally {
    await recycle?.finish()
  }
  const { checkout, worktree, taskFolder } = checkoutResult
  const { created } = checkout
  const worktreeId = composeWorktreeId(repo.id, created.path)
  onWorkspaceCreated?.(worktreeId)
  const lineage = recordWorkspaceLineageForCreatedWorktree(
    store,
    args,
    worktree,
    createdAt,
    noteLineage
  )
  authorizeLocalCreateRoots(create, checkout, taskFolder)

  // Shared paths and private copies must exist before setup scripts need them.
  const { includeCopyWarning } = await materializeWorktreeContentPaths(
    repo,
    created.path,
    create.gitOptions,
    timing
  )
  const preparedSetup = await prepareLocalCreateSetup(create, {
    worktreePath,
    createdPath: created.path,
    taskFolder
  })

  // Startup resolves the new id before lifecycle notifications invalidate runtime caches.
  runtime.parts.catalog.invalidateWorktreeCatalog(repo.id)
  const stagedStartup = await startLocalCreateTerminals(create, worktree, preparedSetup)

  extendOrcaWorktreeSettle(repo.id)
  notifyLineageRepos(
    (repoId) => {
      notifyWorktreesChanged(request.mainWindow, repoId)
      // Paired clients otherwise hear of the new checkout only once its held watcher echoes flush.
      runtime.parts.events.notifyWorktreesChangedForRemoteClients(repoId)
    },
    repo.id,
    lineage.lineage?.parentWorktreeId
  )
  return buildLocalCreateResult(create, {
    worktree,
    lineage,
    addResult: checkout.addResult,
    baseFallback: base.baseFallback,
    staleBase,
    taskFolder,
    includeCopyWarning,
    preparedSetup,
    stagedStartup
  })
}
