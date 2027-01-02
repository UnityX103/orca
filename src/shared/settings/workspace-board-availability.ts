/** Main-owned Workspace board rollout state; kept for profile storage and upstream merges. */
export type WorkspaceBoardRolloutSettings = {
  /** Preserved on disk; this personal build enables the Workspace board for all profiles. */
  workspaceBoardAvailable?: boolean
}

/** Personal build keeps the Workspace board enabled regardless of persisted rollout stamps. */
export function isWorkspaceBoardAvailable(
  _settings?: WorkspaceBoardRolloutSettings | null
): boolean {
  return true
}
