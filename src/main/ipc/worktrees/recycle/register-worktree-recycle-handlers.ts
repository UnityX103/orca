import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import type {
  WorktreePoolCleanup,
  WorktreePoolSelection,
  WorktreeRecycleRequest,
  WorktreeRecycleSettings
} from '../../../../shared/worktree/recycle/worktree-recycle-types'
import { notifyWorktreesChanged } from '../worktree-remote'
import { splitWorktreeId } from '../../../../shared/worktree/id'

export function registerWorktreeRecycleHandlers(
  { runtime, mainWindow }: WorktreeIpcContext,
  ipc: IpcHandleRegistrar
): void {
  ipc.handle('worktrees:recycleHostStatus', () => runtime.getNativeWorktreeRecycleStatus())
  ipc.handle('worktrees:setRecycleHostEnabled', (_event, enabled: boolean) =>
    runtime.setNativeWorktreeRecycleEnabled(enabled)
  )
  ipc.handle('worktrees:recycleAvailability', (_event, repoId: string) =>
    runtime.getWorktreeRecycleAvailability(repoId)
  )
  ipc.handle(
    'worktrees:recyclePool',
    (_event, repoId: string, estimate?: WorktreePoolSelection[]) =>
      runtime.getWorktreeRecyclePool(repoId, estimate)
  )
  ipc.handle(
    'worktrees:recycleSettings',
    (_event, repoId: string, settings: WorktreeRecycleSettings) =>
      runtime.setWorktreeRecycleSettings(repoId, settings)
  )
  ipc.handle('worktrees:recycleRule', (_event, repoId: string) =>
    runtime.getWorktreeRecycleRule(repoId)
  )
  ipc.handle('worktrees:approveRecycleRule', (_event, repoId: string, hash: string) =>
    runtime.approveWorktreeRecycleRule(repoId, hash)
  )
  ipc.handle(
    'worktrees:reconcileRecyclePool',
    (_event, repoId: string, selection: WorktreePoolSelection) =>
      runtime.reconcileWorktreeRecyclePool(repoId, selection)
  )
  ipc.handle('worktrees:recycle', async (_event, args: WorktreeRecycleRequest) => {
    const result = await runtime.recycleManagedWorktree(args)
    const target = splitWorktreeId(result.worktreeId)
    if (target) {
      notifyWorktreesChanged(mainWindow, target.repoId)
    }
    return result
  })
  ipc.handle('worktrees:evictRecyclePool', (_event, args: WorktreePoolCleanup) =>
    runtime.evictWorktreeRecyclePool(args)
  )
}
