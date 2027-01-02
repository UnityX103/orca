import type { Repo } from '#shared/repository/repo-types'
import { withStoredBranchPrefixCase } from '../../../workspaces/creation/stored-branch-prefix'
import { WorktreeCreateCollisionError } from '#shared/new-workspace/worktree-create-collision'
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
  getSuffixAfterHighestTakenBranch,
  getWorktreeCreateCandidate,
  WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS
} from '../../../workspaces/creation/worktree-create-candidates'
import { createRetiredNameLookup } from '#shared/worktree/naming/retired-name-registry'
import type {
  RuntimeManagedWorktreeCreateArgs,
  RuntimeLocalWorktreeCreateCandidate
} from './runtime-managed-worktree-create-types'
import {
  isAllowedPushTargetRemoteConflict,
  isMatchingSelectedGitHubPr
} from '../../../workspaces/creation/selected-review-branch'
import {
  findSelectedReview,
  allowsImplicitBranchReuse,
  resolveCandidateBranchConflict
} from '../../../workspaces/creation/worktree-create-branch'
import { resolveCreateBranchName } from '../../../git/worktrees/creation/resolve-create-branch-name'
import type { BranchConflictKind } from '../../../git/refs/resolution/repo-branch-conflict'
import { runtimePathExists } from '../catalog/runtime-worktree-filesystem'
import { assertNoPendingWorktreeRemovalConflict } from '../../../workspaces/removal/worktree-removal-table'
import {
  resolveCreatePathAlias,
  type WorktreeCreatePathClaim
} from '../../../workspaces/creation/worktree-create-in-flight'
import { isReservedWorktreeCreatePath } from '../../../workspaces/recycle/worktree-recycle-host'
import { allocateExternalFixedSlotName } from '../../../workspaces/creation/worktree-pool-placement'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { HostedReviewExecutionOptions } from '../../../source-control/hosted-review-git-options'
import type { RemoteTrackingBase } from '../../repositories/runtime-remote-fetch-controller'
import {
  resolveInitialCandidateNaming,
  type InitialCandidateNaming
} from './runtime-local-worktree-create-candidate-names'

type BranchSettings = ReturnType<typeof getWorktreePathSettings> & {
  branchPrefix: string
  branchPrefixCustom?: string
}

type CreateCandidateArgs = {
  request: RuntimeManagedWorktreeCreateArgs
  repo: Repo
  settings: BranchSettings
  worktreePathSettings: ReturnType<typeof getWorktreePathSettings>
  workspaceRoot: string
  fixedSlotNaming?: boolean
  username: string
  hasGitCompanion?: boolean
  store?: RuntimeStore
  baseBranch: string
  remoteTrackingBase?: RemoteTrackingBase | null
  localWorktreeGitOptions: { wslDistro?: string }
  hostedReviewExecutionContext?: HostedReviewExecutionOptions
  pathClaim: WorktreeCreatePathClaim
}

type FreeCandidate = Pick<
  RuntimeLocalWorktreeCreateCandidate,
  | 'effectiveRequestedName'
  | 'effectiveSanitizedName'
  | 'branchName'
  | 'checkoutExistingBranch'
  | 'worktreePath'
>

export async function resolveRuntimeLocalWorktreeCreateCandidate(
  args: CreateCandidateArgs
): Promise<RuntimeLocalWorktreeCreateCandidate> {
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
  await assertNoPendingRemoval(args, naming, exactName)
  const candidate = await findFreeCandidate(args, naming, branchSettings, exactName)
  const displayNameRequest = resolveWorktreeCreateDisplayNameRequest(
    args.request.displayName,
    args.request.displayNameKind,
    args.request.name,
    args.request.cliProvenance?.kind === 'created-by-cli',
    args.request.nameWasGenerated === true
  )
  return {
    ...candidate,
    requestedDisplayName: displayNameRequest.value,
    displayNameKind: displayNameRequest.kind,
    effectiveNameWasGenerated: naming.shouldRetireGeneratedName
  }
}

/** Tries name candidates in order until one has a free branch and a claimed path. */
async function findFreeCandidate(
  args: CreateCandidateArgs,
  naming: InitialCandidateNaming,
  branchSettings: BranchSettings,
  exactName: boolean
): Promise<FreeCandidate> {
  const { request, repo, settings, localWorktreeGitOptions: gitOptions } = args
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
  const maxAttempts =
    shouldRetireGeneratedName || selectedReuseBranchName || effectiveBranchNameOverride
      ? WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS
      : WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS * 2

  let branchName = naming.initialBranchName
  let selectedExistingLocalBranchName = naming.selectedExistingLocalBranchName
  let conflict: BranchConflictKind | null = null

  for (let suffix = 1, attempts = 0; attempts < maxAttempts; suffix += 1) {
    if (exactName && suffix > 1) {
      throw exactNameTakenError(request.name)
    }
    if (attempts === WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS) {
      suffix = await getSuffixAfterHighestTakenBranch(repo.path, branchName, suffix - 1, gitOptions)
    }
    const candidate = shouldRetireGeneratedName
      ? getGeneratedWorktreeCreateCandidate(
          sanitizedName,
          suffix,
          retiredNameRegistry?.exhaustedTiers
        )
      : getWorktreeCreateCandidate(sanitizedName, suffix)
    if (isRetiredName?.(candidate)) {
      continue
    }
    attempts += 1
    const names = {
      effectiveRequestedName:
        !shouldRetireGeneratedName && request.name.trim()
          ? getWorktreeCreateCandidate(request.name, suffix)
          : candidate,
      effectiveSanitizedName: candidate
    }
    if (selectedReuseBranchName) {
      const worktreePath = await claimFreePath(args, candidate)
      if (worktreePath) {
        return {
          ...names,
          branchName: naming.initialBranchName,
          checkoutExistingBranch: naming.checkoutExistingBranch,
          worktreePath
        }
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
      ? candidate
      : getWorktreeCreateCandidate(branchSafeName, suffix)
    const spellBranchName = (prefixSettings: BranchSettings) =>
      resolveCreateBranchName(
        repo.path,
        branchOverride,
        branchLeaf,
        prefixSettings,
        args.username,
        gitOptions,
        !exactName
      )
    branchName = await spellBranchName(branchSettings)
    const effectiveDisableImplicitReuse =
      !selectedExistingLocalBranchName &&
      (disableImplicitReuse || (suffix > 1 && disableImplicitReuseOnRetry))
    const resolvedBranch = await resolveCandidateBranchConflict({
      repoPath: repo.path,
      branchName,
      configuredBranchName:
        branchSettings === settings ? branchName : await spellBranchName(settings),
      baseBranch: args.baseBranch,
      exactName,
      preferExistingBranch:
        !effectiveDisableImplicitReuse &&
        Boolean(effectiveBranchNameOverride || selectedExistingLocalBranchName),
      allowImplicitReuse: !effectiveDisableImplicitReuse && allowsImplicitBranchReuse(request),
      gitOptions
    })
    branchName = resolvedBranch.branchName
    const { checkoutExistingBranch } = resolvedBranch
    if (checkoutExistingBranch && !selectedExistingLocalBranchName) {
      // Path retries must retain the adopted branch.
      selectedExistingLocalBranchName = branchName
    }
    // A selected review may adopt its remote branch, but exact mode only creates a new one.
    const isSelectedReviewBranch =
      !exactName &&
      isAllowedPushTargetRemoteConflict(resolvedBranch.conflict, branchName, request) &&
      (await isBranchOfSelectedReview(args, branchName))
    conflict = isSelectedReviewBranch ? null : resolvedBranch.conflict
    if (conflict) {
      continue
    }
    if (
      !checkoutExistingBranch &&
      !isSelectedReviewBranch &&
      (await hasUnselectedGitHubPr(args, branchName))
    ) {
      continue
    }
    const worktreePath = await claimFreePath(args, candidate)
    if (worktreePath) {
      return { ...names, branchName, checkoutExistingBranch, worktreePath }
    }
  }

  if (conflict) {
    throw new WorktreeCreateCollisionError(
      `Branch "${branchName}" already exists ${conflict === 'local' ? 'locally' : 'on a remote'}.`
    )
  }
  throw new Error(
    `Could not find an available worktree path for "${sanitizedName}". Pick a different worktree name.`
  )
}

async function assertNoPendingRemoval(
  args: CreateCandidateArgs,
  naming: InitialCandidateNaming,
  exactName: boolean
): Promise<void> {
  const { request, repo } = args
  const {
    sanitizedName,
    branchSafeName,
    effectiveBranchNameOverride,
    shouldRetireGeneratedName,
    selectedReuseBranchName
  } = naming
  if (
    (shouldRetireGeneratedName || request.nameWasGenerated === true) &&
    !effectiveBranchNameOverride
  ) {
    return
  }
  assertNoPendingWorktreeRemovalConflict(repo.path, {
    worktreePath:
      shouldRetireGeneratedName || request.nameWasGenerated === true
        ? undefined
        : getCandidatePath(args, sanitizedName),
    branch:
      selectedReuseBranchName ||
      effectiveBranchNameOverride ||
      (await resolveCreateBranchName(
        repo.path,
        undefined,
        branchSafeName,
        args.settings,
        args.username,
        args.localWorktreeGitOptions,
        !exactName
      ))
  })
}

function getCandidatePath(args: CreateCandidateArgs, sanitizedName: string): string {
  return ensurePathWithinWorkspace(
    computeWorktreePath(
      sanitizedName,
      args.repo.path,
      args.worktreePathSettings,
      args.workspaceRoot
    ),
    args.workspaceRoot
  )
}

async function claimFreePath(
  args: CreateCandidateArgs,
  sanitizedName: string
): Promise<string | null> {
  if (args.fixedSlotNaming) {
    try {
      return allocateExternalFixedSlotName({
        rootPath: args.workspaceRoot,
        directory: args.store?.getProfileStorageDirectory?.(),
        repoId: args.repo.id,
        pathClaim: args.pathClaim,
        isReservedPath: (candidate) =>
          isReservedWorktreeCreatePath(args.store, args.repo, candidate)
      }).slotPath
    } catch {
      return null
    }
  }
  const worktreePath = getCandidatePath(args, sanitizedName)
  const aliasPath = await resolveCreatePathAlias(worktreePath)
  const isBlocked = async (): Promise<boolean> =>
    isReservedWorktreeCreatePath(args.store, args.repo, worktreePath, aliasPath) ||
    (await runtimePathExists(worktreePath)) ||
    (aliasPath !== worktreePath && (await runtimePathExists(aliasPath)))
  if (await isBlocked()) {
    return null
  }
  if (!args.pathClaim.claim(aliasPath)) {
    return null
  }
  if (await isBlocked()) {
    args.pathClaim.release()
    return null
  }
  return worktreePath
}

async function isBranchOfSelectedReview(
  args: CreateCandidateArgs,
  branchName: string
): Promise<boolean> {
  const review = await findSelectedReview(
    { args: args.request, repo: args.repo, gitOptions: args.localWorktreeGitOptions },
    branchName,
    args.hostedReviewExecutionContext
  )
  return review?.matchesSelected === true
}

async function hasUnselectedGitHubPr(
  args: CreateCandidateArgs,
  branchName: string
): Promise<boolean> {
  // GitHub may be unreachable, rate-limited, or signed out.
  const existingPR = await getLocalGitHubPrForBranch(
    args.repo.path,
    branchName,
    args.localWorktreeGitOptions
  ).catch(() => null)
  return existingPR !== null && !isMatchingSelectedGitHubPr(existingPR, args.request, branchName)
}
