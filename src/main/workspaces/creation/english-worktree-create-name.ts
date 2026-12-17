import { WorktreeCreateEnglishBranchRequiredError } from '../../../shared/new-workspace/worktree-create-collision'
import { isGeneratedWorktreeCreateName } from '../../../shared/new-workspace/worktree-create-retry-policy'
import { containsNonAscii } from '../../../shared/worktree/naming/english-branch-name'
import { replaceKnownEmojiWithShortcodes } from '../../../shared/text/emoji-shortcode-catalog'
import type { RetiredNameRegistry } from '../../../shared/worktree/naming/retired-name-registry'
import { selectSuggestedCreatureName } from '../../../shared/worktree/naming/worktree-name-suggestion'
import {
  sanitizeEnglishWorktreeBranchName,
  sanitizeEnglishWorktreeBranchSegments,
  sanitizeEnglishWorktreeName
} from '../../ipc/worktrees/paths/worktree-name-sanitization'

export type ResolvedEnglishCreateNames = {
  sanitizedName: string
  branchSafeName: string
  branchNameOverride: string | undefined
  effectiveNameWasGenerated: boolean
  /** True when non-ASCII stripping altered the requested name/override; callers must not implicitly open an unrelated existing ASCII branch. */
  disableImplicitReuse: boolean
}

export function pickFallbackEnglishCreatureName(
  usedNames: Iterable<string>,
  retiredNameRegistry: RetiredNameRegistry | null
): string {
  const combinedUsed = new Set<string>()
  for (const name of usedNames) {
    combinedUsed.add(name)
  }
  if (retiredNameRegistry) {
    for (const retired of retiredNameRegistry.names) {
      combinedUsed.add(retired)
    }
  }
  return selectSuggestedCreatureName(
    combinedUsed,
    undefined,
    retiredNameRegistry?.exhaustedTiers ?? 0
  )
}

/** Resolve English ASCII folder/branch base names for a NEW workspace branch before suffixing and conflict checks. */
export function resolveEnglishNewWorktreeNames(args: {
  requestedName: string
  branchNameOverride?: string
  exactName: boolean
  nameWasGenerated: boolean
  gitPlatform: NodeJS.Platform
  retiredNameRegistry: RetiredNameRegistry | null
  usedNames?: Iterable<string>
}): ResolvedEnglishCreateNames {
  const {
    requestedName,
    branchNameOverride,
    exactName,
    nameWasGenerated,
    gitPlatform,
    retiredNameRegistry,
    usedNames = []
  } = args

  // Check raw non-ASCII before accent folding so create-exact never silently rewrites `café` -> `cafe`
  // and non-exact creates never implicitly open an unrelated existing ASCII branch after folding.
  const nameHasNonAscii = containsNonAscii(replaceKnownEmojiWithShortcodes(requestedName))
  const overrideHasNonAscii = Boolean(branchNameOverride && containsNonAscii(branchNameOverride))

  if (exactName) {
    if (nameHasNonAscii || overrideHasNonAscii) {
      throw new WorktreeCreateEnglishBranchRequiredError(
        `Exact branch name "${branchNameOverride ?? requestedName}" must use English ASCII characters.`
      )
    }
    const englishName = sanitizeEnglishWorktreeName(requestedName, gitPlatform)
    const englishBranch = sanitizeEnglishWorktreeBranchName(requestedName, gitPlatform)
    if (!englishName || !englishBranch) {
      throw new WorktreeCreateEnglishBranchRequiredError(
        `Exact branch name "${branchNameOverride ?? requestedName}" must use English ASCII characters.`
      )
    }
    return {
      sanitizedName: englishName,
      branchSafeName: englishBranch,
      // Preserve exact ASCII branchNameOverride verbatim (e.g. `fix+api`) instead of rewriting characters.
      branchNameOverride,
      effectiveNameWasGenerated: false,
      disableImplicitReuse: false
    }
  }

  const englishName = sanitizeEnglishWorktreeName(requestedName, gitPlatform)
  const englishBranch = sanitizeEnglishWorktreeBranchName(requestedName, gitPlatform)
  // Keep valid ASCII branch overrides verbatim (e.g. `fix+api`) instead of rewriting characters.
  const englishOverride = branchNameOverride
    ? overrideHasNonAscii
      ? sanitizeEnglishWorktreeBranchSegments(branchNameOverride, gitPlatform)
      : branchNameOverride
    : undefined

  if (!englishName || !englishBranch) {
    const creature = pickFallbackEnglishCreatureName(usedNames, retiredNameRegistry)
    return {
      sanitizedName: creature,
      branchSafeName: creature,
      branchNameOverride: englishOverride || undefined,
      // A randomly picked creature folder must always be retired, even when an English branch override is provided.
      effectiveNameWasGenerated: true,
      disableImplicitReuse: true
    }
  }

  return {
    sanitizedName: englishName,
    branchSafeName: englishBranch,
    branchNameOverride: branchNameOverride ? englishOverride || undefined : undefined,
    effectiveNameWasGenerated: nameWasGenerated && isGeneratedWorktreeCreateName(englishName),
    disableImplicitReuse: nameHasNonAscii || overrideHasNonAscii
  }
}

/** Resolve English ASCII folder name when opening/reusing an existing branch (branch stays verbatim). */
export function resolveEnglishReuseFolderName(args: {
  requestedName: string
  gitPlatform: NodeJS.Platform
  retiredNameRegistry: RetiredNameRegistry | null
  usedNames?: Iterable<string>
}): { sanitizedName: string; effectiveNameWasGenerated: boolean } {
  const englishName = sanitizeEnglishWorktreeName(args.requestedName, args.gitPlatform)
  if (englishName) {
    return { sanitizedName: englishName, effectiveNameWasGenerated: false }
  }
  return {
    sanitizedName: pickFallbackEnglishCreatureName(args.usedNames ?? [], args.retiredNameRegistry),
    effectiveNameWasGenerated: true
  }
}
