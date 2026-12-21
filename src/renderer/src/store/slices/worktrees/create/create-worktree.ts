import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { showWorktreeCreateWarningToast } from './worktree-create-warning-toast'
import { reviewSetupTrustMismatch } from './created-worktree-setup-trust'
import { runtimeRpcTargetForAuthorityKey } from '@/runtime/rpc/targets/runtime-client-target'
import { repoHostId } from '../listing/worktree-host-ownership'
import {
  isUnresolvedOwnerHostId,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { adoptFromEndpoint } from '../../../host-catalog/endpoint-catalog-adoption'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { AppState } from '../../../types'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'
import { pickClientWorktreeCreateSettings } from './client-worktree-create-settings'
import {
  CLIENT_WORKTREE_CREATE_MAX_ATTEMPTS,
  getClientWorktreeCreateCandidate,
  getGeneratedWorktreeCreateRetryCandidate,
  isRetryableWorktreeCreateConflict
} from '../../../../../../shared/new-workspace/worktree-create-retry-policy'
import {
  containsNonAscii,
  sanitizeEnglishBranchNameShared,
  sanitizeEnglishWorkspaceNameShared
} from '../../../../../../shared/worktree/naming/english-branch-name'
import { EMPTY_RETIRED_NAME_REGISTRY } from '../../../../../../shared/worktree/naming/retired-name-registry'
import { getSuggestedCreatureName } from '@/components/sidebar/workspace-creation/naming/worktree-name-suggestions'
import { assertRuntimeEnvironmentCapability } from '../../../../runtime/rpc/compatibility/runtime-capability-proof'
import { runtimeTargetSupportsCapability } from '../../../../runtime/rpc/compatibility/runtime-target-capability'
import { runtimeTargetForRepoOwner } from '@/lib/workspace/ownership/repo-runtime-owner'
import {
  WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY,
  WORKTREE_OPEN_EXISTING_BRANCH_RUNTIME_CAPABILITY,
  WORKTREE_OPEN_EXISTING_BRANCH_V2_RUNTIME_CAPABILITY,
  WORKTREE_OPEN_EXISTING_BRANCH_V2_REQUEST_RUNTIME_CAPABILITY
} from '../../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { showCreatedWorktreeBaseRefNotices } from './created-worktree-base-ref-notices'
import { applyCreatedWorktree } from './created-worktree-state-merge'
import type { WorktreeCreateRequest } from './worktree-create-payload'
import { holdCreatedSidebarWorkspace } from '@/components/sidebar/sidebar-feed/sidebar-pending-layer'
import { resolveCreateCrossStoreParent } from './worktree-create-cross-store-parent'
import { runCreateAttempt } from './worktree-create-attempt'
import type { RuntimeStatuses } from '../../runtime-status/views/runtime-status-owner'
import {
  lostRequestedParent,
  notifyWorktreeParentDropped,
  resolveWorktreeCreateParent
} from './worktree-create-parent-pick'

/** The create body; `callState` is the store as it was when the caller invoked createWorktree. */
export type CreateWorktreeBody = (
  callState: AppState,
  ...args: Parameters<WorktreeSlice['createWorktree']>
) => ReturnType<WorktreeSlice['createWorktree']>

export function createCreateWorktree(
  set: WorktreeSliceSet,
  get: WorktreeSliceGet,
  readStatuses: () => RuntimeStatuses
): CreateWorktreeBody {
  return async (
    callState,
    repoId,
    name,
    baseBranch,
    setupDecision = 'inherit',
    sparseCheckout,
    telemetrySource,
    displayName,
    linkedIssue,
    linkedPR,
    pushTarget,
    createdWithAgent,
    linkedLinearIssue,
    branchNameOverride,
    workspaceStatus,
    linkedGitLabMR,
    linkedGitLabIssue,
    startup,
    pendingFirstAgentMessageRename,
    creationId,
    linkedLinearIssueWorkspaceId,
    linkedLinearIssueOrganizationUrlKey,
    linkedBitbucketPR,
    linkedAzureDevOpsPR,
    linkedGiteaPR,
    compareBaseRef,
    options
  ) => {
    const request: WorktreeCreateRequest = {
      repoId,
      name,
      baseBranch,
      setupDecision,
      sparseCheckout,
      telemetrySource,
      displayName,
      linkedIssue,
      linkedPR,
      pushTarget,
      createdWithAgent,
      linkedLinearIssue,
      branchNameOverride,
      workspaceStatus,
      linkedGitLabMR,
      linkedGitLabIssue,
      startup,
      pendingFirstAgentMessageRename,
      creationId,
      linkedLinearIssueWorkspaceId,
      linkedLinearIssueOrganizationUrlKey,
      linkedBitbucketPR,
      linkedAzureDevOpsPR,
      linkedGiteaPR,
      compareBaseRef,
      options
    }
    // Reads before the first await use the call-time store, as when this body was eager.
    let parentState = callState
    try {
      // Why: manual sort is user-authored order; stamp new workspaces at the top rather than relying on sortOrder fallback.
      const manualOrder = callState.sortBy === 'manual' ? Date.now() : undefined
      if (isUnresolvedOwnerHostId(options?.executionHostId)) {
        // Why: the direct-SSH fallback below would otherwise create it on this machine.
        throw new Error('The workspace host is unresolved. Choose a host and retry.')
      }
      // Direct SSH still uses desktop IPC; paired runtimes use their captured environment.
      const target = options?.executionHostId
        ? (runtimeRpcTargetForAuthorityKey(options.executionHostId) ?? { kind: 'local' as const })
        : runtimeTargetForRepoOwner(callState, repoId)
      if (!target) {
        throw new Error('The project host is unresolved. Choose a host and retry.')
      }
      const creationHostId = adoptFromEndpoint(target, {
        kind: 'createdWorktree',
        requestedHostId: options?.executionHostId,
        resolveOwnHostId: () => repoHostId(callState, repoId)
      })
      if (options?.branchIntent === 'create-exact') {
        if (options.provisionedRoot) {
          throw new Error('An exact-name create cannot adopt a provisioned root.')
        }
        // The caller checked this host's capability; another await here would let the active parent drift.
        request.branchIntent = 'create-exact'
      } else if (options?.branchIntent) {
        const capability =
          options.branchIntent === 'open-existing-v2'
            ? WORKTREE_OPEN_EXISTING_BRANCH_V2_REQUEST_RUNTIME_CAPABILITY
            : options.branchIntent === 'create-new'
              ? WORKTREE_OPEN_EXISTING_BRANCH_V2_RUNTIME_CAPABILITY
              : WORKTREE_OPEN_EXISTING_BRANCH_RUNTIME_CAPABILITY
        if (!(await runtimeTargetSupportsCapability(target, capability))) {
          throw new Error(
            'Update Orca on the workspace host to reuse a branch or explicitly create a separate branch.'
          )
        }
        request.branchIntent = options.branchIntent
        parentState = get()
      }
      // Why outside the retry loop: a branch-name conflict retry must not re-warn about the same dropped pick.
      const parent = resolveWorktreeCreateParent(
        parentState,
        options?.parentWorktreeId,
        creationHostId
      )
      let warnedParentDropped = false
      const warnParentDroppedOnce = (): void => {
        if (!warnedParentDropped) {
          warnedParentDropped = true
          notifyWorktreeParentDropped(get(), parent)
        }
      }
      if (parent.staleBeforeCreate) {
        warnParentDroppedOnce()
      }
      const crossStoreParent = await resolveCreateCrossStoreParent(get(), readStatuses(), target, {
        pick: parent,
        requestedParentWorktreeId: options?.parentWorktreeId,
        note: options?.note,
        warnParentDropped: warnParentDroppedOnce
      })
      if (
        target.kind === 'environment' &&
        (options?.linkedWorkItem?.provider === 'jira' ||
          options?.linkedTaskSourceContext?.provider === 'jira')
      ) {
        await assertRuntimeEnvironmentCapability(
          target.environmentId,
          WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY,
          'Update the remote runtime to link Jira'
        )
      }
      if (
        options?.provisionedRoot &&
        target.kind === 'environment' &&
        options.provisionedRoot.executionHostId !== toRuntimeExecutionHostId(target.environmentId)
      ) {
        throw new Error("The provisioned root's host does not match the workspace host.")
      }
      // Legacy-host retry (`attempt >= 1`) creates a new suffixed branch and must never append `-2` onto non-ASCII.
      const mayRetryNewBranch =
        request.branchIntent !== 'open-existing' &&
        request.branchIntent !== 'open-existing-v2' &&
        request.branchIntent !== 'create-exact' &&
        !options?.provisionedRoot
      let retryBaseName = name
      let retryNameWasGenerated = Boolean(options?.nameWasGenerated)
      let retryBaseBranchOverride = branchNameOverride
      if (
        mayRetryNewBranch &&
        (containsNonAscii(name) || (branchNameOverride && containsNonAscii(branchNameOverride)))
      ) {
        if (containsNonAscii(name)) {
          if (!request.displayName) {
            request.displayName = name
          }
          const asciiName = sanitizeEnglishWorkspaceNameShared(name)
          if (asciiName) {
            retryBaseName = asciiName
          } else {
            const retired = await window.api.worktrees
              .listRetiredNames({ repoId })
              .catch(() => EMPTY_RETIRED_NAME_REGISTRY)
            retryBaseName = getSuggestedCreatureName(
              selectWorktreesByRepo(get()) ?? {},
              undefined,
              retired
            )
            retryNameWasGenerated = true
          }
        }
        if (branchNameOverride && containsNonAscii(branchNameOverride)) {
          const asciiOverride = sanitizeEnglishBranchNameShared(branchNameOverride)
          retryBaseBranchOverride = asciiOverride || undefined
        }
      }
      for (let attempt = 0; attempt < CLIENT_WORKTREE_CREATE_MAX_ATTEMPTS; attempt += 1) {
        try {
          const attemptRequest =
            attempt === 0 || !retryNameWasGenerated
              ? request
              : {
                  ...request,
                  options: { ...request.options, nameWasGenerated: true }
                }
          const outcome = await runCreateAttempt(
            attemptRequest,
            {
              name:
                attempt === 0
                  ? name
                  : retryNameWasGenerated
                    ? getGeneratedWorktreeCreateRetryCandidate(retryBaseName, attempt)
                    : getClientWorktreeCreateCandidate(retryBaseName, attempt),
              // Why: older runtimes reject exact PR branch overrides on collision, so retry both branch and worktree names.
              branchNameOverride:
                attempt === 0
                  ? branchNameOverride
                  : retryBaseBranchOverride
                    ? getClientWorktreeCreateCandidate(retryBaseBranchOverride, attempt)
                    : undefined,
              parentWorkspace: parent.parentWorkspace,
              ...crossStoreParent,
              manualOrder
            },
            target,
            pickClientWorktreeCreateSettings(get().settings)
          )
          if (lostRequestedParent(outcome, parent, target)) {
            warnParentDroppedOnce()
          }
          const adoptedWorktree = applyCreatedWorktree(set, repoId, outcome.result, creationHostId)
          const created = get().getKnownWorktreeById(outcome.result.worktree.id, creationHostId)
          if (created) {
            holdCreatedSidebarWorkspace({ worktree: created })
          }
          const { result } = outcome
          if (result.reusedFromPool) {
            toast.success(translate('worktree.recycle.reused', 'Workspace directory reused'))
          }
          showWorktreeCreateWarningToast(result.warning)
          reviewSetupTrustMismatch(
            get,
            repoId,
            creationHostId,
            result,
            target,
            options?.hookTrustContext
          )
          showCreatedWorktreeBaseRefNotices(result, target, creationHostId, get)
          return { ...result, worktree: adoptedWorktree }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          const shouldRetry =
            request.branchIntent !== 'open-existing-v2' &&
            request.branchIntent !== 'create-exact' &&
            isRetryableWorktreeCreateConflict(message)
          if (!shouldRetry || attempt === CLIENT_WORKTREE_CREATE_MAX_ATTEMPTS - 1) {
            throw error
          }
        }
      }

      throw new Error('Failed to create worktree after retrying branch conflicts.')
    } catch (err) {
      console.error('Failed to create worktree:', err)
      throw err
    }
  }
}
