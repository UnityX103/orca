import { getWorkspaceAttachments } from '../../../../../shared/workspace-attachments/workspace-attachments'
import { workspaceHasCnbWorkItem } from '../../../../../shared/cnb/cnb-work-item-workspace'
import type { Worktree } from '../../../../../shared/worktree/types'

export function buildCnbWorkItemWorkspaceAttachmentIndex(
  worktrees: readonly Worktree[]
): ReadonlyMap<string, readonly Worktree[]> {
  const index = new Map<string, Worktree[]>()
  for (const worktree of worktrees) {
    if (worktree.isArchived) {
      continue
    }
    for (const item of getWorkspaceAttachments(worktree)) {
      if (item.provider !== 'cnb' || item.number == null) {
        continue
      }
      const key = `${item.type}:${item.number}`
      const bucket = index.get(key)
      if (!bucket) {
        index.set(key, [worktree])
      } else if (bucket.at(-1) !== worktree) {
        bucket.push(worktree)
      }
    }
  }
  return index
}

/** A CNB issue/PR is attached when a workspace carries a cnb link for the same repo, type and number. */
export function findCnbWorkItemWorkspaceAttachment(
  worktrees: readonly Worktree[],
  repoId: string | null | undefined,
  type: 'issue' | 'pr',
  number: number,
  sourceUrl?: string
): Worktree | null {
  return (
    worktrees.find((worktree) =>
      workspaceHasCnbWorkItem(worktree, repoId, type, number, sourceUrl)
    ) ?? null
  )
}

export function findCnbWorkItemWorkspaceAttachmentInIndex(
  index: ReadonlyMap<string, readonly Worktree[]>,
  repoId: string | null | undefined,
  type: 'issue' | 'pr',
  number: number,
  sourceUrl?: string
): Worktree | null {
  const candidates = index.get(`${type}:${number}`)
  if (!candidates || candidates.length === 0) {
    return null
  }
  return findCnbWorkItemWorkspaceAttachment(candidates, repoId, type, number, sourceUrl)
}
