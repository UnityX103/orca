import '@/lib/workspace/display/workspace-emoji-shortcodes'
import { loadWorkspaceEmojiShortcodeDataset } from '@/lib/workspace/display/workspace-emoji-shortcode-dataset'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import {
  normalizeSuggestedName,
  selectSuggestedCreatureName,
  suggestionPathBasename
} from '../../../../../shared/worktree/naming/worktree-name-suggestion'
import {
  containsNonAscii,
  sanitizeEnglishBranchNameShared
} from '../../../../../shared/worktree/naming/english-branch-name'
import { WorktreeCreateEnglishBranchRequiredError } from '../../../../../shared/new-workspace/worktree-create-collision'
import { replaceKnownEmojiWithShortcodes } from '../../../../../shared/text/emoji-shortcode-catalog'
import {
  EMPTY_RETIRED_NAME_REGISTRY,
  type RetiredNameRegistry
} from '../../../../../shared/worktree/naming/retired-name-registry'

function pickProvisionedRootCreatureName(
  worktreesByRepo: Record<string, { path: string; branch?: string }[]>,
  retired: RetiredNameRegistry
): string {
  const used = new Set<string>()
  for (const worktrees of Object.values(worktreesByRepo)) {
    for (const worktree of worktrees) {
      used.add(normalizeSuggestedName(suggestionPathBasename(worktree.path)))
      const shortBranch = worktree.branch?.replace(/^refs\/heads\//, '').trim()
      if (shortBranch) {
        used.add(normalizeSuggestedName(shortBranch))
        used.add(normalizeSuggestedName(shortBranch.slice(shortBranch.lastIndexOf('/') + 1)))
      }
    }
  }
  for (const retiredName of retired.names) {
    used.add(normalizeSuggestedName(retiredName))
  }
  return selectSuggestedCreatureName(used, undefined, retired.exhaustedTiers)
}

export async function resolveProvisionedRootBranch(args: {
  request: WorktreeCreationRequest
  sourceRepoId: string
  worktreesByRepo: Record<string, { path: string; branch?: string }[]>
}): Promise<{ ok: true; branch: string; generated: boolean } | { ok: false; error: string }> {
  const { request, sourceRepoId, worktreesByRepo } = args
  const rawBranch = request.branchNameOverride ?? request.name
  const hasLinkedReview =
    request.linkedPR != null ||
    request.linkedGitLabMR != null ||
    request.linkedBitbucketPR != null ||
    request.linkedAzureDevOpsPR != null ||
    request.linkedGiteaPR != null
  const isExistingBranchFlow =
    request.branchIntent === 'open-existing' ||
    request.branchIntent === 'open-existing-v2' ||
    (request.branchIntent !== 'create-exact' &&
      request.branchIntent !== 'create-new' &&
      hasLinkedReview &&
      Boolean(request.branchNameOverride) &&
      request.pushTarget?.branchName === request.branchNameOverride)
  if (!request.branchNameOverride && containsNonAscii(request.name)) {
    await loadWorkspaceEmojiShortcodeDataset()
  }
  const rawCheckValue = request.branchNameOverride ?? replaceKnownEmojiWithShortcodes(request.name)
  if (
    !isExistingBranchFlow &&
    request.branchIntent === 'create-exact' &&
    containsNonAscii(rawCheckValue)
  ) {
    const error = new WorktreeCreateEnglishBranchRequiredError(
      `Exact branch name "${rawBranch}" must use English ASCII characters.`
    )
    return { ok: false, error: error.message }
  }
  if (!isExistingBranchFlow && containsNonAscii(rawBranch)) {
    const englishBranch = sanitizeEnglishBranchNameShared(rawBranch)
    if (englishBranch) {
      return { ok: true, branch: englishBranch, generated: false }
    }
    const retired = await window.api.worktrees
      .listRetiredNames({ repoId: sourceRepoId })
      .catch(() => EMPTY_RETIRED_NAME_REGISTRY)
    return {
      ok: true,
      branch: pickProvisionedRootCreatureName(worktreesByRepo, retired),
      generated: true
    }
  }
  return { ok: true, branch: rawBranch, generated: false }
}
