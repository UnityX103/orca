import { useAppStore } from '@/store/index'
import { dropWorkspacesOutsideWindow } from './sidebar-window-drop'
import { getWorktreeReorderDropPoint } from './worktree-lineage-drag-drop'
import { dropWriteRows, uniqueDraggedKeys } from './dragged-worktree-copies'
import {
  clearNativeChatDropTargetHighlight,
  insertTextIntoChatDropTarget,
  resolveChatDropTargetAtPoint
} from '../../../native-chat/drop/native-chat-external-drop'
import { getFullDropIndexForWorktreeDragUnit } from './worktree-drag-units'
import { resolveWorktreeSidebarStatusDropCommitTarget } from './worktree-sidebar-drop-preview'
import { getPointerDropStatusTarget, shouldPreferSidebarStatusDropTarget } from './status-target'
import type {
  WorktreeDropCommitContext,
  WorktreeStatusDropAtIndexArgs
} from './drop-commit-context'
import type { WorktreeSidebarStatusDropTarget } from './worktree-sidebar-drop-preview'
import { NO_WORKTREE_SIDEBAR_DROP_TARGET, type WorktreePointerDrag } from './row-state'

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
  clearNativeChatDropTargetHighlight()
  if (
    dropWorkspacesOutsideWindow(event, drag.pickedCopies) ||
    drag.windowOnly ||
    !ctx.refreshWorktreeDragSession()
  ) {
    ctx.clearWorktreeDrag()
    return
  }
  const chatDropTarget = resolveChatDropTargetAtPoint(event.clientX, event.clientY, {
    allowTabStrip: true
  })
  if (chatDropTarget) {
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
      insertTextIntoChatDropTarget(chatDropTarget, paths.join(' '))
    }
    ctx.clearWorktreeDrag()
    return
  }
  if (ctx.scrollRef.current) {
    const sidebarRect = ctx.scrollRef.current.getBoundingClientRect()
    if (event.clientX > sidebarRect.right || event.clientX < sidebarRect.left) {
      ctx.clearWorktreeDrag()
      return
    }
  }
  {
    const preferredStatusTarget = ctx.getEligibleLineageDropTarget(
      ctx.scrollRef.current
        ? getPointerDropStatusTarget({
            container: ctx.scrollRef.current,
            x: event.clientX,
            y: event.clientY
          })
        : NO_WORKTREE_SIDEBAR_DROP_TARGET,
      drag.pickedCopies
    )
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
