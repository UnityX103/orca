import type { Repo } from '../../../../shared/repository/repo-types'
import { isGeneratedWorktreeCreateName } from '../../../../shared/new-workspace/worktree-create-retry-policy'
import { containsNonAscii } from '../../../../shared/worktree/naming/english-branch-name'
import type { RetiredNameRegistry } from '../../../../shared/worktree/naming/retired-name-registry'
import { suggestionPathBasename } from '../../../../shared/worktree/naming/worktree-name-suggestion'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import {
  sanitizeEnglishWorktreeBranchSegments,
  sanitizeWorktreeBranchName,
  sanitizeWorktreeName,
  type getWorktreePathSettings
} from '../../../ipc/worktrees/paths/worktree-logic'
import { resolveCreateBranchName } from '../../../git/worktrees/creation/resolve-create-branch-name'
import {
  resolveEnglishNewWorktreeNames,
  resolveEnglishReuseFolderName
} from '../../../workspaces/creation/english-worktree-create-name'
import { getRetiredNameRegistryForRepo } from '../../../workspaces/removal/retirement/worktree-name-retirement'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { getSelectedReviewBranch } from '../../integrations/reviews/selected-review-branch'
import type { RemoteTrackingBase } from '../../repositories/runtime-remote-fetch-controller'
import { resolveExplicitReuseBranch } from './runtime-local-worktree-create-explicit-reuse'
import { resolveLegacyRemoteBranch } from './runtime-local-worktree-create-legacy-branch'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import { canCheckoutExistingLocalBranch } from './runtime-worktree-create-git'

export type InitialCandidateNaming = {
  sanitizedName: string
  branchSafeName: string
  effectiveBranchNameOverride: string | undefined
  retryBranchNameOverride: string | undefined
  shouldRetireGeneratedName: boolean
  disableImplicitReuse: boolean
  disableImplicitReuseOnRetry: boolean
  retiredNameRegistry: RetiredNameRegistry | null
  selectedReuseBranchName: string | null
  selectedExistingLocalBranchName: string | null
  checkoutExistingBranch: boolean
  initialBranchName: string
}

function collectUsedWorktreeBasenames(store: RuntimeStore | undefined): string[] {
  const used: string[] = []
  for (const worktreeId of Object.keys(store?.getAllWorktreeMeta?.() ?? {})) {
    const parsed = splitWorktreeId(worktreeId)
    if (parsed) {
      used.push(suggestionPathBasename(parsed.worktreePath))
    }
  }
  return used
}

export async function resolveInitialCandidateNaming(args: {
  request: RuntimeManagedWorktreeCreateArgs
  repo: Repo
  settings: ReturnType<typeof getWorktreePathSettings> & {
    branchPrefix: string
    branchPrefixCustom?: string
  }
  username: string
  store?: RuntimeStore
  baseBranch: string
  remoteTrackingBase?: RemoteTrackingBase | null
  localWorktreeGitOptions: { wslDistro?: string }
  gitPlatform: NodeJS.Platform
  exactName: boolean
}): Promise<InitialCandidateNaming> {
  const rawSanitizedName = sanitizeWorktreeName(args.request.name, args.gitPlatform)
  const rawBranchSafeName = sanitizeWorktreeBranchName(args.request.name, args.gitPlatform)
  const selectedReviewBranch = getSelectedReviewBranch(args.request)
  const needsRetiredRegistry =
    (args.request.nameWasGenerated === true && isGeneratedWorktreeCreateName(rawSanitizedName)) ||
    containsNonAscii(args.request.name) ||
    Boolean(args.request.branchNameOverride && containsNonAscii(args.request.branchNameOverride))
  const retiredNameRegistry =
    needsRetiredRegistry &&
    args.store?.getRetiredWorktreeNameRegistry &&
    args.store.addRetiredWorktreeName &&
    args.store.mergeRetiredWorktreeNames
      ? await getRetiredNameRegistryForRepo(
          args.store as Parameters<typeof getRetiredNameRegistryForRepo>[0],
          args.repo,
          args.store.getRepos(),
          args.settings
        )
      : null
  const usedBasenames = needsRetiredRegistry ? collectUsedWorktreeBasenames(args.store) : []

  let initialBranchName = ''
  let checkoutExistingBranch = false
  let selectedExistingLocalBranchName: string | null = null
  let selectedReuseBranchName = await resolveLegacyRemoteBranch({
    ...args,
    sanitizedName: rawSanitizedName
  })
  if (selectedReuseBranchName) {
    initialBranchName = selectedReuseBranchName
  }
  const explicitReuse = await resolveExplicitReuseBranch({
    ...args,
    sanitizedName: rawSanitizedName
  })
  if (explicitReuse) {
    initialBranchName = explicitReuse.branchName
    checkoutExistingBranch = explicitReuse.checkoutExistingBranch
    selectedReuseBranchName = initialBranchName
  }

  const allowImplicitReuseBase = args.request.branchIntent !== 'create-new' && !args.exactName
  // Explicit create-exact / create-new intents must never bypass English branch checks via PR/MR metadata.
  const adoptingExistingReviewBranch = Boolean(
    allowImplicitReuseBase &&
    selectedReviewBranch &&
    args.request.branchNameOverride &&
    (args.request.pushTarget?.branchName === args.request.branchNameOverride ||
      args.remoteTrackingBase?.branch === args.request.branchNameOverride)
  )
  if (
    !selectedReuseBranchName &&
    !adoptingExistingReviewBranch &&
    allowImplicitReuseBase &&
    (containsNonAscii(args.request.name) ||
      Boolean(args.request.branchNameOverride && containsNonAscii(args.request.branchNameOverride)))
  ) {
    try {
      const originalBranchCandidate = await resolveCreateBranchName(
        args.repo.path,
        args.request.branchNameOverride,
        rawBranchSafeName,
        args.settings,
        args.username,
        args.localWorktreeGitOptions,
        true
      )
      if (
        await canCheckoutExistingLocalBranch(
          args.repo.path,
          originalBranchCandidate,
          args.baseBranch,
          args.localWorktreeGitOptions
        )
      ) {
        initialBranchName = originalBranchCandidate
        checkoutExistingBranch = true
        selectedExistingLocalBranchName = originalBranchCandidate
        selectedReuseBranchName = originalBranchCandidate
      }
    } catch {
      // Unusable raw ref falls through to English new-branch normalization.
    }
  }

  if (selectedReuseBranchName || adoptingExistingReviewBranch) {
    const reuseFolder = resolveEnglishReuseFolderName({
      requestedName: args.request.name,
      gitPlatform: args.gitPlatform,
      retiredNameRegistry,
      usedNames: usedBasenames
    })
    const retryBranchNameOverride = args.request.branchNameOverride
      ? containsNonAscii(args.request.branchNameOverride)
        ? sanitizeEnglishWorktreeBranchSegments(
            args.request.branchNameOverride,
            args.gitPlatform
          ) || undefined
        : args.request.branchNameOverride
      : undefined
    return {
      sanitizedName: reuseFolder.sanitizedName,
      branchSafeName: reuseFolder.sanitizedName,
      effectiveBranchNameOverride: args.request.branchNameOverride,
      retryBranchNameOverride,
      shouldRetireGeneratedName:
        reuseFolder.effectiveNameWasGenerated ||
        (args.request.nameWasGenerated === true &&
          isGeneratedWorktreeCreateName(reuseFolder.sanitizedName)),
      disableImplicitReuse: false,
      disableImplicitReuseOnRetry: Boolean(
        args.request.branchNameOverride && containsNonAscii(args.request.branchNameOverride)
      ),
      retiredNameRegistry,
      selectedReuseBranchName,
      selectedExistingLocalBranchName,
      checkoutExistingBranch,
      initialBranchName
    }
  }

  const english = resolveEnglishNewWorktreeNames({
    requestedName: args.request.name,
    branchNameOverride: args.request.branchNameOverride,
    exactName: args.exactName,
    nameWasGenerated: args.request.nameWasGenerated === true,
    gitPlatform: args.gitPlatform,
    retiredNameRegistry,
    usedNames: usedBasenames
  })
  return {
    sanitizedName: english.sanitizedName,
    branchSafeName: english.branchSafeName,
    effectiveBranchNameOverride: english.branchNameOverride,
    retryBranchNameOverride: english.branchNameOverride,
    shouldRetireGeneratedName: english.effectiveNameWasGenerated,
    disableImplicitReuse: english.disableImplicitReuse,
    disableImplicitReuseOnRetry: english.disableImplicitReuse,
    retiredNameRegistry,
    selectedReuseBranchName,
    selectedExistingLocalBranchName,
    checkoutExistingBranch,
    initialBranchName
  }
}
