/** Workspace board has been removed; keep the predicate for call sites and future upstream merges. */
export type WorkspaceBoardRolloutSettings = {
  workspaceBoardAvailable?: boolean
}

export function isWorkspaceBoardAvailable(
  _settings?: WorkspaceBoardRolloutSettings | null
): boolean {
  return false
}
