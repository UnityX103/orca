import type { Repo } from '../../../shared/repository/repo-types'
import type { WorktreeRecycleSettings } from '../../../shared/worktree/recycle/worktree-recycle-types'

type RecycleFields = Pick<Repo, 'worktreeRecycle' | 'worktreeRecycleApprovedRuleHash'>

export function stripRepoRecycleFields<T extends object>(
  row: T & Partial<RecycleFields>
): Omit<T, keyof RecycleFields> {
  const { worktreeRecycle: _settings, worktreeRecycleApprovedRuleHash: _approval, ...rest } = row
  return rest
}

function projectRecycleSettingsForClient(
  settings: WorktreeRecycleSettings
): WorktreeRecycleSettings {
  // Never expose host-local scripts or external volume identifiers/paths on generic Repo projections.
  const { externalPool: _externalPool, ...safe } = settings
  void _externalPool
  return { ...safe, ruleScript: '' }
}

export function projectRepoRecycleForClient(repo: Repo): Repo {
  const { worktreeRecycle } = repo
  if (!worktreeRecycle && !('worktreeRecycleApprovedRuleHash' in repo)) {
    return repo
  }
  return {
    ...stripRepoRecycleFields(repo),
    ...(worktreeRecycle
      ? { worktreeRecycle: projectRecycleSettingsForClient(worktreeRecycle) }
      : {})
  }
}
