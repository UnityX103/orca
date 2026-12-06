import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { WorktreeRecycleHostStatus } from '../../../shared/worktree/recycle/worktree-recycle-types'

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
