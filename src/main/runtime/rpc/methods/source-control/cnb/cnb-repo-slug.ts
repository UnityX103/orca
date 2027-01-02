import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { cnbForgeProvider } from '../../../../../cnb/forge-provider'
import { getLocalProjectWorktreeGitOptions } from '../../../../../workspaces/execution-host/project-runtime-git-options'
import { getStoredRepoExecutionHostId } from '../../../../../workspaces/execution-host/repo-execution-host'
import { guardWslUncPathAccess } from '../../../../../wsl/filesystem/wsl-unc-access-gate'
import type { OrcaRuntimeService } from '../../../../orca-runtime'

export async function resolveCnbRepoSlug(
  runtime: OrcaRuntimeService,
  repoSelector: string,
  preloaded?: {
    repo: Repo
    localGitExecOptions: ReturnType<typeof getLocalProjectWorktreeGitOptions>
  }
): Promise<string | null> {
  let repo = preloaded?.repo
  if (!repo) {
    try {
      repo = await runtime.showRepo(repoSelector)
    } catch {
      return null
    }
  }
  if (!isGitRepoKind(repo)) {
    return null
  }
  const localGitExecOptions =
    preloaded?.localGitExecOptions ??
    getLocalProjectWorktreeGitOptions(runtime.parts.host.requireStore(), repo)
  return guardWslUncPathAccess(
    repo.path,
    () =>
      cnbForgeProvider.resolveRepository({
        repoPath: repo.path,
        executionHostId: getStoredRepoExecutionHostId(repo),
        localGitExecOptions
      }),
    { wslDistro: localGitExecOptions.wslDistro }
  ).catch(() => null)
}
