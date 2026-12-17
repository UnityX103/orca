import { containsNonAscii } from '../../../../shared/worktree/naming/english-branch-name'
import { selectSuggestedCreatureName } from '../../../../shared/worktree/naming/worktree-name-suggestion'
import { sanitizeEnglishWorktreeBranchSegments } from '../../../ipc/worktrees/paths/worktree-name-sanitization'
import { runTaskFolderGit } from './task-folder-git'

/** Ensure newly created companion branches use English ASCII and avoid existing local branch collisions. */
export async function resolveCompanionMemberBranchName(
  companionRepoPath: string,
  anchorBranchName: string
): Promise<string> {
  if (!containsNonAscii(anchorBranchName)) {
    return anchorBranchName
  }
  const existingRefs = (
    await runTaskFolderGit(companionRepoPath, [
      'for-each-ref',
      '--format=%(refname:short)',
      'refs/heads/'
    ]).catch(() => '')
  )
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const existingExact = new Set(existingRefs.map((ref) => ref.toLowerCase()))
  const english = sanitizeEnglishWorktreeBranchSegments(anchorBranchName, process.platform)
  if (english) {
    let candidate = english
    let suffix = 2
    while (existingExact.has(candidate.toLowerCase()) && suffix < 10_000) {
      candidate = `${english}-${suffix}`
      suffix += 1
    }
    return candidate
  }
  const usedLeafNames = existingRefs.flatMap((ref) => [ref, ref.slice(ref.lastIndexOf('/') + 1)])
  return selectSuggestedCreatureName(usedLeafNames)
}
