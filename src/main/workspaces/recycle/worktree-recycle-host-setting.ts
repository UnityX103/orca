import {
  getRepoExecutionHostId,
  getRepoRoutingConnectionId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type {
  WorktreeRecycleAvailability,
  WorktreeRecycleHostStatus
} from '../../../shared/worktree/recycle/worktree-recycle-types'
import type { GitWorktreeExecOptions } from '../../git/worktrees/worktree-operation-options'

export type RecycleHostSettings = Pick<GlobalSettings, 'nativeWorktreeRecycleEnabled'>

export function supportsNativeWorktreeRecycle(): boolean {
  return process.platform === 'win32' || process.platform === 'darwin'
}

export function nativeWorktreeRecycleHostStatus(
  settings: RecycleHostSettings
): WorktreeRecycleHostStatus {
  const preference = settings.nativeWorktreeRecycleEnabled
  const inherited = process.env.ORCA_EXPERIMENTAL_WORKTREE_RECYCLE === '1'
  const explicit = typeof preference === 'boolean'
  return {
    gate: !supportsNativeWorktreeRecycle()
      ? 'unsupported'
      : (explicit ? preference : inherited)
        ? 'enabled'
        : 'disabled',
    source: explicit ? 'profile' : inherited ? 'environment' : 'default'
  }
}

export function nativeRecycleHostGate(
  repo: Repo,
  options: GitWorktreeExecOptions,
  settings: RecycleHostSettings
): WorktreeRecycleAvailability['hostGate'] {
  if (
    getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
    getRepoRoutingConnectionId(repo) ||
    isFolderRepo(repo) ||
    options.wslDistro ||
    isWslUncPath(repo.path)
  ) {
    return 'unsupported'
  }
  return nativeWorktreeRecycleHostStatus(settings).gate
}
