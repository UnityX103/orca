import type { Repo } from '../../../shared/repository/repo-types'

type RecycleFields = Pick<Repo, 'worktreeRecycle' | 'worktreeRecycleApprovedRuleHash'>

export function stripRepoRecycleFields<T extends object>(
  row: T & Partial<RecycleFields>
): Omit<T, keyof RecycleFields> {
  const { worktreeRecycle: _settings, worktreeRecycleApprovedRuleHash: _approval, ...rest } = row
  return rest
}

export function projectRepoRecycleForClient(repo: Repo): Repo {
  const { worktreeRecycle } = repo
  if (!worktreeRecycle && !('worktreeRecycleApprovedRuleHash' in repo)) {
    return repo
  }
  return {
    ...stripRepoRecycleFields(repo),
    ...(worktreeRecycle ? { worktreeRecycle: { ...worktreeRecycle, ruleScript: '' } } : {})
  }
}
