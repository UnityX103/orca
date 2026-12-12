import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-run-evidence'

export function sameSelectedCheckout(
  selected: WorkspaceCleanupWorkspace,
  fresh: WorkspaceCleanupWorkspace
): boolean {
  return (
    selected.ref.worktreeInstanceId === fresh.ref.worktreeInstanceId &&
    (!selected.input.git.missingCheckout || fresh.input.git.missingCheckout === true)
  )
}
