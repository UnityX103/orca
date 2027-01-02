import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import type {
  WorktreePoolCleanup,
  WorktreePoolSelection,
  WorktreeRecycleRequest,
  WorktreeRecycleResult,
  WorktreeRecycleSettings
} from '../../../../shared/worktree/recycle/worktree-recycle-types'
import {
  WorktreeRecycleHostOccupancyError,
  type WorktreeRecycleHostOccupancyReply
} from '../../../../shared/worktree/recycle/worktree-recycle-occupancy'
import {
  WorktreePrepareEject,
  WorktreeRecycle
} from '../../../../shared/rpc-contract/workspaces/worktree-recycle-params'
import type {
  BindExternalPoolRequest,
  PrepareEjectRequest
} from '../../../../shared/worktree/recycle/worktree-prepare-eject-types'
import { notifyWorktreesChanged } from '../../../workspaces/catalog/worktree-change-notifications'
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
  ipc.handle(
    'worktrees:recycle',
    async (
      _event,
      args: WorktreeRecycleRequest
    ): Promise<WorktreeRecycleResult | WorktreeRecycleHostOccupancyReply> => {
      const parsed = WorktreeRecycle.safeParse(args)
      if (!parsed.success) {
        throw new Error(parsed.error.issues[0]?.message || 'Invalid workspace recycle request.')
      }
      try {
        const result = await runtime.recycleManagedWorktree(parsed.data)
        const target = splitWorktreeId(result.worktreeId)
        if (target) {
          notifyWorktreesChanged(mainWindow, target.repoId)
        }
        return result
      } catch (error) {
        // Electron strips custom Error fields over IPC, so return occupancy refusal as data.
        if (error instanceof WorktreeRecycleHostOccupancyError) {
          return { occupancyRefused: error.data, message: error.message }
        }
        throw error
      }
    }
  )
  ipc.handle('worktrees:evictRecyclePool', (_event, args: WorktreePoolCleanup) =>
    runtime.evictWorktreeRecyclePool(args)
  )
  ipc.handle('worktrees:bindExternalPool', (_event, args: BindExternalPoolRequest) =>
    runtime.bindExternalRecyclePool(args)
  )
  ipc.handle('worktrees:prepareEject', (_event, args: PrepareEjectRequest) => {
    const parsed = WorktreePrepareEject.safeParse(args)
    if (!parsed.success) {
      throw new Error(parsed.error.issues[0]?.message || 'Invalid prepare-eject request.')
    }
    return runtime.prepareEjectExternalPool(parsed.data, 'local-owner')
  })
}
