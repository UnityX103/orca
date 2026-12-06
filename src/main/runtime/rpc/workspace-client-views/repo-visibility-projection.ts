import {
  effectiveExternalWorktreeVisibility,
  isLegacyRepoForExternalWorktreeVisibility
} from '../../../../shared/worktree/visibility/external-worktree-visibility'
import { WORKTREE_VISIBILITY_DEFAULTS_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RpcContext } from '../core'
import { projectRepoRecycleForClient } from '../../../workspaces/recycle/repo-recycle-fields'

type RepoProjectionContext = Pick<RpcContext, 'clientCapabilities' | 'runtime'>

export function projectRepoVisibilityForClient(repo: Repo, context: RepoProjectionContext): Repo {
  const projected = projectRepoRecycleForClient(repo)
  if (
    context.clientCapabilities?.includes(WORKTREE_VISIBILITY_DEFAULTS_RUNTIME_CAPABILITY) ||
    repo.kind === 'folder' ||
    repo.externalWorktreeVisibility !== undefined
  ) {
    return projected
  }
  const settings = context.runtime.requireStore?.().getSettings()
  return {
    ...projected,
    externalWorktreeVisibility: effectiveExternalWorktreeVisibility(
      repo,
      isLegacyRepoForExternalWorktreeVisibility(repo),
      settings ? (settings.worktreeVisibilityDefaults ?? { external: 'hide' }) : undefined
    )
  }
}

export function projectRepoResultVisibilityForClient<T extends object>(
  result: T,
  context: RepoProjectionContext
): T {
  const repo = (result as { repo?: Repo }).repo
  return repo ? { ...result, repo: projectRepoVisibilityForClient(repo, context) } : result
}
