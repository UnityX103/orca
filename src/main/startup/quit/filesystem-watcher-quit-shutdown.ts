import { closeAllWatchers } from '../../ipc/filesystem/watchers/filesystem-watcher-shutdown'
import { disposeWatcherProcessAndWait } from '../../ipc/filesystem/watcher-process/parcel-watcher-process'
import { disposeWorktreeBaseDirectoryWatchers } from '../../ipc/worktrees/creation/worktree-base-directory-watcher'
import { stopLazyFolderRepoGitUpgradeWatch } from '../../ipc/worktrees/listing/lazy-folder-repo-git-upgrade'
import { mainProcessState as state } from '../main-process-state'

let watcherShutdownPromise: Promise<void> | null = null

export function shutdownWatchersOnce(): Promise<void> {
  if (state.core.watcherShutdownDone) {
    return Promise.resolve()
  }
  if (!watcherShutdownPromise) {
    // Await native watcher unsubscribe and sidecar exit so Windows updates never hit a lingering binary in $INSTDIR.
    stopLazyFolderRepoGitUpgradeWatch()
    watcherShutdownPromise = Promise.allSettled([
      closeAllWatchers(),
      disposeWorktreeBaseDirectoryWatchers()
    ])
      .then((results) => {
        for (const result of results) {
          if (result.status === 'rejected') {
            console.error('[filesystem-watcher] shutdown failed:', result.reason)
          }
        }
        return disposeWatcherProcessAndWait().catch((error: unknown) => {
          console.error('[filesystem-watcher] watcher process exit wait failed:', error)
        })
      })
      .then(() => {
        state.core.watcherShutdownDone = true
      })
  }
  return watcherShutdownPromise
}
