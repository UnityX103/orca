import { Suspense } from 'react'
import { ModalBoundary } from '@/app-shell/root-surfaces/app-root-surface-boundaries'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import {
  cancelOccupiedWorkspaceRecycle,
  retryOccupiedWorkspaceRecycle
} from './project-worktree-recycle-actions'
import { useActiveRecycleOccupancyPrompt } from './worktree-recycle-occupancy-dialog-store'

const LazyWorktreeRecycleOccupancyDialog = lazy(() =>
  import('./WorktreeRecycleOccupancyDialog').then((module) => ({
    default: module.WorktreeRecycleOccupancyDialog
  }))
)

/** Root-hosted so background recycle prompts survive closing context menus, review panes, or settings. */
export function WorktreeRecycleOccupancyDialogHost(): React.JSX.Element | null {
  const prompt = useActiveRecycleOccupancyPrompt()
  if (!prompt) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <ModalBoundary boundaryId="modal.worktree-recycle-occupancy" resetKey={prompt.dedupeKey}>
        <LazyWorktreeRecycleOccupancyDialog
          open
          promptKey={prompt.dedupeKey}
          workspaceLabel={prompt.workspaceLabel}
          occupancy={prompt.occupancy}
          busyAction={prompt.busyAction}
          error={prompt.error}
          onCancel={() => cancelOccupiedWorkspaceRecycle(prompt.dedupeKey)}
          onRetry={() => void retryOccupiedWorkspaceRecycle(prompt.dedupeKey, 'retry')}
          onTerminateAndRecycle={() =>
            void retryOccupiedWorkspaceRecycle(prompt.dedupeKey, 'terminate')
          }
        />
      </ModalBoundary>
    </Suspense>
  )
}
