import { withStoredBranchPrefixCase } from '../../../workspaces/creation/stored-branch-prefix'
import type { Repo } from '../../../../shared/repository/repo-types'
import { WorktreeCreateCollisionError } from '../../../../shared/new-workspace/worktree-create-collision'
import { getLocalGitHubPrForBranch } from '../../../github/client/lookup/local-worktree-branch-pr'
import {
  computeWorktreePath,
  ensurePathWithinWorkspace,
  getWorktreeNameGitPlatform,
  type getWorktreePathSettings
} from '../../../workspaces/paths/worktree-logic'
import { resolveWorktreeCreateDisplayNameRequest } from '../../../workspaces/creation/worktree-display-name'
import { exactNameTakenError } from '../../../workspaces/creation/worktree-create-exact-name'
import {
  getBranchNameOverrideCandidate,
  getGeneratedWorktreeCreateCandidate,
  getWorktreeCreateCandidate,
  WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS
} from '../../../workspaces/creation/worktree-create-candidates'
import { createRetiredNameLookup } from '../../../../shared/worktree/naming/retired-name-registry'
import type {
  RuntimeManagedWorktreeCreateArgs,
  RuntimeLocalWorktreeCreateCandidate
} from './runtime-managed-worktree-create-types'
import {
  getSelectedReviewBranch,
  isAllowedPushTargetRemoteConflict,
  isMatchingSelectedGitHubPr
} from '../../../workspaces/creation/selected-review-branch'
import {
  getSelectedHostedReviewForBranch,
  resolveCandidateBranchConflict
} from '../../../workspaces/creation/worktree-create-branch'
import { resolveCreateBranchName } from '../../../git/worktrees/creation/resolve-create-branch-name'
import { runtimePathExists } from '../catalog/runtime-worktree-filesystem'
import { assertNoPendingWorktreeRemovalConflict } from '../../../workspaces/removal/worktree-removal-table'
import {
  resolveCreatePathAlias,
  type WorktreeCreatePathClaim
} from '../../../workspaces/creation/worktree-create-in-flight'
import { isReservedWorktreeCreatePath } from '../../../workspaces/recycle/worktree-recycle-host'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { HostedReviewExecutionOptions } from '../../../source-control/hosted-review-git-options'
import type { RemoteTrackingBase } from '../../repositories/runtime-remote-fetch-controller'
import { resolveInitialCandidateNaming } from './runtime-local-worktree-create-candidate-names'

export async function resolveRuntimeLocalWorktreeCreateCandidate(args: {
  request: RuntimeManagedWorktreeCreateArgs
  repo: Repo
  settings: ReturnType<typeof getWorktreePathSettings> & {
    branchPrefix: string
    branchPrefixCustom?: string
  }
  worktreePathSettings: ReturnType<typeof getWorktreePathSettings>
  workspaceRoot: string
  username: string
  hasGitCompanion?: boolean
  store?: RuntimeStore
  baseBranch: string
  remoteTrackingBase?: RemoteTrackingBase | null
  localWorktreeGitOptions: { wslDistro?: string }
  hostedReviewExecutionContext?: HostedReviewExecutionOptions
  pathClaim: WorktreeCreatePathClaim
}): Promise<RuntimeLocalWorktreeCreateCandidate> {
  const gitPlatform = getWorktreeNameGitPlatform(args.repo.path, args.localWorktreeGitOptions)
  const exactName = args.request.branchIntent === 'create-exact'
  const branchSettings =
    args.request.branchNameOverride || args.hasGitCompanion
      ? args.settings
      : await withStoredBranchPrefixCase(
          args.repo.path,
          args.localWorktreeGitOptions,
          args.settings,
          args.username
        )
  const naming = await resolveInitialCandidateNaming({ ...args, gitPlatform, exactName })
  const {
    sanitizedName,
    branchSafeName,
    effectiveBranchNameOverride,
    retryBranchNameOverride,
    shouldRetireGeneratedName,
    disableImplicitReuse,
    disableImplicitReuseOnRetry,
    retiredNameRegistry,
    selectedReuseBranchName
  } = naming
  const isRetiredName = retiredNameRegistry ? createRetiredNameLookup(retiredNameRegistry) : null

  let branchName = naming.initialBranchName
  let checkoutExistingBranch = naming.checkoutExistingBranch
  let selectedExistingLocalBranchName = naming.selectedExistingLocalBranchName
  let branchConflictKind: 'local' | 'remote' | null = null
  let worktreePath = ''
  let worktreePathResolved = false
  let effectiveRequestedName = args.request.name
  let effectiveSanitizedName = sanitizedName

  if (
    (!shouldRetireGeneratedName && args.request.nameWasGenerated !== true) ||
    effectiveBranchNameOverride
  ) {
    assertNoPendingWorktreeRemovalConflict(args.repo.path, {
      worktreePath:
        shouldRetireGeneratedName || args.request.nameWasGenerated === true
          ? undefined
          : ensurePathWithinWorkspace(
              computeWorktreePath(sanitizedName, args.repo.path, args.worktreePathSettings),
              args.workspaceRoot
            ),
      branch:
        selectedReuseBranchName ||
        effectiveBranchNameOverride ||
        (await resolveCreateBranchName(
          args.repo.path,
          undefined,
          branchSafeName,
          args.settings,
          args.username,
          args.localWorktreeGitOptions,
          !exactName
        ))
    })
  }

  const pathIsAvailable = async (): Promise<boolean> => {
    worktreePath = ensurePathWithinWorkspace(
      computeWorktreePath(effectiveSanitizedName, args.repo.path, args.worktreePathSettings),
      args.workspaceRoot
    )
    const aliasPath = await resolveCreatePathAlias(worktreePath)
    const isBlocked = async (): Promise<boolean> =>
      isReservedWorktreeCreatePath(args.store, args.repo, worktreePath, aliasPath) ||
      (await runtimePathExists(worktreePath)) ||
      (aliasPath !== worktreePath && (await runtimePathExists(aliasPath)))
    if (await isBlocked()) {
      return false
    }
    if (!args.pathClaim.claim(aliasPath)) {
      return false
    }
    if (await isBlocked()) {
      args.pathClaim.release()
      return false
    }
    return true
  }

  for (let suffix = 1, attempts = 0; attempts < WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS; suffix += 1) {
    if (exactName && suffix > 1) {
      throw exactNameTakenError(args.request.name)
    }
    effectiveSanitizedName = shouldRetireGeneratedName
      ? getGeneratedWorktreeCreateCandidate(
          sanitizedName,
          suffix,
          retiredNameRegistry?.exhaustedTiers
        )
      : getWorktreeCreateCandidate(sanitizedName, suffix)
    effectiveRequestedName = shouldRetireGeneratedName
      ? effectiveSanitizedName
      : args.request.name.trim()
        ? getWorktreeCreateCandidate(args.request.name, suffix)
        : effectiveSanitizedName
    if (isRetiredName?.(effectiveSanitizedName)) {
      continue
    }
    attempts += 1
    if (selectedReuseBranchName) {
      if (await pathIsAvailable()) {
        worktreePathResolved = true
        break
      }
      continue
    }
    const branchOverride =
      selectedExistingLocalBranchName ??
      getBranchNameOverrideCandidate(
        suffix === 1 ? effectiveBranchNameOverride : retryBranchNameOverride,
        suffix
      )
    const branchLeaf = shouldRetireGeneratedName
      ? effectiveSanitizedName
      : getWorktreeCreateCandidate(branchSafeName, suffix)
    const nameBranch = (settings: typeof args.settings) =>
      resolveCreateBranchName(
        args.repo.path,
        branchOverride,
        branchLeaf,
        settings,
        args.username,
        args.localWorktreeGitOptions,
        !exactName
      )
    branchName = await nameBranch(branchSettings)
    const effectiveDisableImplicitReuse =
      !selectedExistingLocalBranchName &&
      (disableImplicitReuse || (suffix > 1 && disableImplicitReuseOnRetry))
    const resolvedBranch = await resolveCandidateBranchConflict({
      repoPath: args.repo.path,
      branchName,
      configuredBranchName:
        branchSettings === args.settings ? branchName : await nameBranch(args.settings),
      baseBranch: args.baseBranch,
      exactName,
      preferExistingBranch:
        !effectiveDisableImplicitReuse &&
        Boolean(effectiveBranchNameOverride || selectedExistingLocalBranchName),
      allowImplicitReuse:
        !effectiveDisableImplicitReuse && args.request.branchIntent !== 'create-new' && !exactName,
      gitOptions: args.localWorktreeGitOptions
    })
    branchName = resolvedBranch.branchName
    branchConflictKind = resolvedBranch.conflict
    checkoutExistingBranch = resolvedBranch.checkoutExistingBranch
    if (checkoutExistingBranch && !selectedExistingLocalBranchName) {
      selectedExistingLocalBranchName = branchName
    }
    const allowedPushTargetRemoteConflict =
      !exactName &&
      branchConflictKind &&
      isAllowedPushTargetRemoteConflict(branchConflictKind, branchName, args.request)
    let selectedReviewConflictMatched = false
    if (branchConflictKind) {
      if (allowedPushTargetRemoteConflict) {
        let existingPR: Awaited<ReturnType<typeof getLocalGitHubPrForBranch>> | null = null
        const selectedReview = getSelectedReviewBranch(args.request)
        if (selectedReview?.provider === 'github') {
          try {
            existingPR = await getLocalGitHubPrForBranch(
              args.repo.path,
              branchName,
              args.localWorktreeGitOptions,
              {
                number: selectedReview.number,
                request: args.request,
                preference: args.repo.issueSourcePreference
              }
            )
          } catch {}
          if (isMatchingSelectedGitHubPr(existingPR, args.request, branchName)) {
            branchConflictKind = null
            selectedReviewConflictMatched = true
          }
        } else if (selectedReview) {
          const review = await getSelectedHostedReviewForBranch(
            args.repo,
            branchName,
            args.request,
            args.hostedReviewExecutionContext ?? {}
          ).catch(() => null)
          if (review?.matchesSelected) {
            branchConflictKind = null
            selectedReviewConflictMatched = true
          }
        }
      }
      if (branchConflictKind) {
        continue
      }
    }
    if (!checkoutExistingBranch && !selectedReviewConflictMatched) {
      let existingPR: Awaited<ReturnType<typeof getLocalGitHubPrForBranch>> | null = null
      try {
        existingPR = await getLocalGitHubPrForBranch(
          args.repo.path,
          branchName,
          args.localWorktreeGitOptions
        )
      } catch {}
      if (existingPR && !isMatchingSelectedGitHubPr(existingPR, args.request, branchName)) {
        continue
      }
    }
    if (await pathIsAvailable()) {
      worktreePathResolved = true
      break
    }
  }
  if (!worktreePathResolved) {
    if (branchConflictKind) {
      throw new WorktreeCreateCollisionError(
        `Branch "${branchName}" already exists ${branchConflictKind === 'local' ? 'locally' : 'on a remote'}.`
      )
    }
    throw new Error(
      `Could not find an available worktree path for "${sanitizedName}". Pick a different worktree name.`
    )
  }
  const displayNameRequest = resolveWorktreeCreateDisplayNameRequest(
    args.request.displayName,
    args.request.displayNameKind,
    args.request.name,
    args.request.cliProvenance?.kind === 'created-by-cli',
    args.request.nameWasGenerated === true
  )
  return {
    effectiveRequestedName,
    requestedDisplayName: displayNameRequest.value,
    displayNameKind: displayNameRequest.kind,
    effectiveSanitizedName,
    effectiveNameWasGenerated: shouldRetireGeneratedName,
    branchName,
    checkoutExistingBranch,
    worktreePath
  }
}
