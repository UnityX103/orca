import { useAppStore } from '@/store/index'
import { dropWorkspacesOutsideWindow } from './sidebar-window-drop'
import { getWorktreeReorderDropPoint } from './worktree-lineage-drag-drop'
import { dropWriteRows, uniqueDraggedKeys } from './dragged-worktree-copies'
import {
  getWorkspaceKanbanSidebarDropGroups,
  resolveWorkspaceKanbanSidebarFullLaneDropIndex
} from '../../workspace-board/drag/workspace-kanban-sidebar-drop'
import {
  clearNativeChatDropTargetHighlight,
  insertTextIntoChatDropTarget
} from '../../../native-chat/drop/native-chat-external-drop'
import { getFullDropIndexForWorktreeDragUnit } from './worktree-drag-units'
import { resolveWorktreeSidebarStatusDropCommitTarget } from './worktree-sidebar-drop-preview'
import { getPointerDragTarget, shouldPreferSidebarStatusDropTarget } from './status-target'
import { isBackAtDragStart } from './worktree-sidebar-drag-autoscroll'
import type {
  WorktreeDropCommitContext,
  WorktreeStatusDropAtIndexArgs
} from './drop-commit-context'
import type { WorktreeSidebarStatusDropTarget } from './worktree-sidebar-drop-preview'
import type { WorktreePointerDrag } from './row-state'
import { clearBoardPreviewTriggerDwell } from './pointer-flush'
import { resolveWorktreeDropTarget } from './worktree-drop-target'

type PointerDropCommitArgs = {
  event: PointerEvent
  drag: WorktreePointerDrag
  ctx: WorktreeDropCommitContext
  onWorkspaceBoardDragPreviewCommit: () => void
  onDropWorktreesOnWorkspaceBoard: (args: WorktreeStatusDropAtIndexArgs) => void
}

function commitStatusOrPinDrop(
  args: PointerDropCommitArgs,
  target: WorktreeSidebarStatusDropTarget & { lineageParentIdentity?: string | null },
  dropIndex: number | null
): void {
  const { drag, ctx } = args
  if (target.isPinDrop) {
    ctx.onPinWorktrees(drag.draggedIds)
    return
  }
  if (!target.status) {
    return
  }
  if (dropIndex === null) {
    ctx.onMoveWorktreesToStatus(drag.reorderDraggedIds, target.status)
    return
  }
  ctx.onMoveWorktreesToStatusAtIndex({
    worktreeIds: drag.reorderDraggedIds,
    status: target.status,
    dropIndex,
    groups: ctx.getWorktreeDragGroups()
  })
}

export function commitWorktreePointerDrop(args: PointerDropCommitArgs): void {
  const { event, drag, ctx } = args
  clearBoardPreviewTriggerDwell(drag)
  clearNativeChatDropTargetHighlight()
  const windowDrop = dropWorkspacesOutsideWindow(event, drag.pickedCopies)
  if (windowDrop || drag.windowOnly || !ctx.refreshWorktreeDragSession()) {
    ctx.clearWorktreeDrag(windowDrop || undefined)
    return
  }

  const dropTarget = resolveWorktreeDropTarget({
    x: event.clientX,
    y: event.clientY,
    drag,
    sidebarElement: ctx.scrollRef.current,
    allowBoardFallback: true
  })

  switch (dropTarget.kind) {
    case 'outside':
    case 'window-only':
    case 'board-trigger':
    case 'none':
      ctx.clearWorktreeDrag()
      return
    case 'chat': {
      const state = useAppStore.getState()
      const rowsFor = dropWriteRows(state, drag.pickedCopies)
      const paths = [
        ...new Set(
          uniqueDraggedKeys(drag.pickedCopies)
            .flatMap((key) => rowsFor.orderByKey(key))
            .map((row) => row.path)
            .filter((path): path is string => Boolean(path))
        )
      ]
      if (paths.length > 0) {
        insertTextIntoChatDropTarget(dropTarget.target, paths.join(' '))
      }
      ctx.clearWorktreeDrag()
      return
    }
    case 'board-pin':
      args.onWorkspaceBoardDragPreviewCommit()
      ctx.onPinWorktrees(drag.draggedIds)
      ctx.clearWorktreeDrag()
      return
    case 'board-lane':
      args.onWorkspaceBoardDragPreviewCommit()
      args.onDropWorktreesOnWorkspaceBoard({
        worktreeIds: drag.reorderDraggedIds,
        draggedCopies: drag.draggedCopies,
        status: dropTarget.target.status,
        // Board search separates the rendered drop-index space from full-lane membership.
        dropIndex: resolveWorkspaceKanbanSidebarFullLaneDropIndex(
          dropTarget.target.status,
          dropTarget.target.dropIndex
        ),
        groups: getWorkspaceKanbanSidebarDropGroups()
      })
      ctx.clearWorktreeDrag()
      return
    case 'board-surface':
      args.onWorkspaceBoardDragPreviewCommit()
      ctx.clearWorktreeDrag()
      return
    case 'sidebar':
      break
  }

  if (!isBackAtDragStart(drag.start, event.clientY, ctx.scrollRef.current)) {
    const preferredStatusTarget = getPointerDragTarget(drag, ctx, event.clientX, event.clientY)
    if (preferredStatusTarget.lineageParentIdentity) {
      ctx.commitWorktreeLineageParentDrop(
        drag.pickedCopies,
        preferredStatusTarget.lineageParentIdentity
      )
      ctx.clearWorktreeDrag()
      return
    }
    if (
      shouldPreferSidebarStatusDropTarget({
        sourceGroupKey: drag.sourceGroupKey,
        target: preferredStatusTarget,
        workspaceStatuses: ctx.workspaceStatuses
      })
    ) {
      const statusDrop = preferredStatusTarget.status
        ? ctx.computeWorktreeStatusDrop({
            pointerY: event.clientY,
            status: preferredStatusTarget.status,
            draggedKeys: drag.reorderDraggedKeys
          })
        : null
      commitStatusOrPinDrop(args, preferredStatusTarget, statusDrop?.dropIndex ?? null)
      ctx.clearWorktreeDrag()
      return
    }
    const drop = ctx.computeWorktreeDrop(event.clientY)
    if (drop) {
      const rawDropPoint = getWorktreeReorderDropPoint(event, drop, ctx.scrollRef.current)
      const dropPoint =
        ctx.captureParentRetention?.(rawDropPoint, drag.pickedCopies, drag.sourceGroupKey) ??
        rawDropPoint
      ctx.onReorderWorktrees({
        groups: ctx.getWorktreeDragGroups(),
        sourceGroupKey: drag.sourceGroupKey,
        draggedKeys: drag.reorderDraggedKeys,
        dropIndex: getFullDropIndexForWorktreeDragUnit({
          groups: ctx.getWorktreeDragUnitGroups(),
          sourceGroupKey: drag.sourceGroupKey,
          dropIndex: drop.dropIndex
        })
      })
      ctx.clearReorderedWorktreeParents({
        draggedIds: drag.draggedIds,
        sourceGroupKey: drag.sourceGroupKey,
        pickedCopies: drag.pickedCopies,
        dropPoint
      })
    } else if (ctx.scrollRef.current) {
      const currentPreview = preferredStatusTarget.status
        ? ctx.computeWorktreeStatusDrop({
            pointerY: event.clientY,
            status: preferredStatusTarget.status,
            draggedKeys: drag.reorderDraggedKeys
          })
        : null
      const { target, preview: statusDrop } = resolveWorktreeSidebarStatusDropCommitTarget({
        currentTarget: preferredStatusTarget,
        currentPreview,
        latestTrackedTarget: drag.latestStatusDropTarget,
        x: event.clientX,
        y: event.clientY
      })
      if (target.lineageParentIdentity) {
        ctx.commitWorktreeLineageParentDrop(drag.pickedCopies, target.lineageParentIdentity)
      } else {
        commitStatusOrPinDrop(args, target, statusDrop?.dropIndex ?? null)
      }
    }
  }
  ctx.clearWorktreeDrag()
}
