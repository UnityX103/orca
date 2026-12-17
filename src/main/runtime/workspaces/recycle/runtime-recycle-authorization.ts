import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeRecycleRequest } from '../../../../shared/worktree/recycle/worktree-recycle-types'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import { assertNoPendingWorktreeRemovalConflict } from '../../../workspaces/removal/worktree-removal-table'
import { listStructuredSessionsForWorktree } from '../removal/structured-session-worktree-teardown'
import { assertNoRecycleScopedWorkspaceAction } from '../../../workspaces/recycle/worktree-recycle-action-fence'
import type { RecycleCheckout } from '../../../workspaces/recycle/worktree-recycle-git'
import {
  assertHostRecyclePathUnusedWithGrace,
  terminateHostRecycleOccupyingProcesses,
  type RecycleOccupancyApprovalContext
} from '../../../workspaces/recycle/worktree-recycle-occupancy'
import {
  assertRecycleRuleApproved,
  resolveRecycleRule
} from '../../../workspaces/recycle/worktree-recycle-rule'
import { recycleProject } from './runtime-recycle-configuration'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

export async function authorizeManagedWorktreeRecycleBase(args: {
  getStore: () => RuntimeStore
  repoId: string
  repo: Repo
  directory: string
  target: { id: string; path: string }
  request: WorktreeRecycleRequest
  hasLiveTerminals: () => Promise<boolean>
}): Promise<void> {
  const { getStore, repoId, repo, directory, target, request, hasLiveTerminals } = args
  assertNoRecycleScopedWorkspaceAction(target.id, target.path)
  const store = getStore()
  const currentProject = recycleProject(store, repoId)
  if (
    !currentProject.available ||
    currentProject.repo.path !== repo.path ||
    currentProject.directory !== directory ||
    JSON.stringify(currentProject.repo.worktreeRecycle) !== JSON.stringify(repo.worktreeRecycle) ||
    currentProject.repo.worktreeRecycleApprovedRuleHash !== repo.worktreeRecycleApprovedRuleHash
  ) {
    throw new Error('Recycle settings changed. Retry with the current settings.')
  }
  const rule = await resolveRecycleRule(currentProject.repo)
  if (!rule || rule.hash !== request.expectedRuleHash) {
    throw new Error('The recycle rule changed. Review it again.')
  }
  assertRecycleRuleApproved(currentProject.repo, rule, request.approvedRuleHash)
  const meta = readWorktreeMetaForHost(store, target.id, LOCAL_EXECUTION_HOST_ID)
  if (
    meta?.instanceId !== request.expectedInstanceId ||
    !meta.orcaCreatedAt ||
    !meta.orcaCreationSource ||
    meta.archivedCheckout ||
    meta.isArchived ||
    meta.taskFolderRoot ||
    meta.sparseDirectories?.length
  ) {
    throw new Error('Only an active, Orca-created full checkout can be recycled.')
  }
  if (
    store
      .listAutomations?.()
      .some(
        (automation) =>
          automation.enabled &&
          automation.workspaceMode === 'existing' &&
          automation.workspaceId &&
          worktreeIdsEqual(automation.workspaceId, target.id)
      )
  ) {
    throw new Error('An enabled automation still uses this workspace.')
  }
  assertNoPendingWorktreeRemovalConflict(repo.path, { worktreePath: target.path })
  if (
    (await hasLiveTerminals()) ||
    listStructuredSessionsForWorktree(target.id, {}).live.length > 0
  ) {
    throw new Error('Sleep this workspace before recycling. It still has running sessions.')
  }
  assertNoRecycleScopedWorkspaceAction(target.id, target.path)
}

export function createManagedWorktreeRecycleOccupancyGuards(args: {
  target: { id: string; path: string }
  request: WorktreeRecycleRequest
}) {
  const { target, request } = args
  const approvalContextFor = (checkout: RecycleCheckout): RecycleOccupancyApprovalContext => ({
    hostId: LOCAL_EXECUTION_HOST_ID,
    worktreeId: target.id,
    expectedInstanceId: request.expectedInstanceId,
    expectedRuleHash: request.expectedRuleHash,
    path: checkout.path,
    physicalPath: checkout.physicalPath,
    checkoutIdentity: checkout.identity
  })
  const authorizeOccupancy = async (
    checkout: RecycleCheckout,
    occupancyOptions?: { mintApproval: boolean }
  ) => {
    await assertHostRecyclePathUnusedWithGrace(
      checkout.path,
      occupancyOptions?.mintApproval === false ? undefined : approvalContextFor(checkout)
    )
    assertNoRecycleScopedWorkspaceAction(target.id, target.path)
  }
  let terminationConsumed = false
  const terminateApprovedOccupancy = request.terminateOccupancyApproval
    ? async (checkout: RecycleCheckout) => {
        if (terminationConsumed || !request.terminateOccupancyApproval) {
          return
        }
        terminationConsumed = true
        await terminateHostRecycleOccupyingProcesses(
          approvalContextFor(checkout),
          request.terminateOccupancyApproval
        )
      }
    : undefined
  return { authorizeOccupancy, terminateApprovedOccupancy }
}
