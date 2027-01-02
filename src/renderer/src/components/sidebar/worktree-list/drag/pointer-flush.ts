import { isBackAtDragStart } from './worktree-sidebar-drag-autoscroll'
import type React from 'react'
import type { WorkspaceStatus } from '#shared/worktree/types'
import {
  applyWorkspaceKanbanSidebarDropTargetVisual,
  clearWorkspaceKanbanSidebarDropTargetVisual,
  hasWorkspaceKanbanSidebarDropBoard
} from '../../workspace-board/drag/workspace-kanban-sidebar-drop'
import {
  clearNativeChatDropTargetHighlight,
  setNativeChatDropTargetHighlight
} from '../../../native-chat/drop/native-chat-external-drop'
import { updateSidebarDragPreviewPosition } from '../../../../lib/dom/worktree-sidebar-pointer-drag-dom'
import {
  isMultiCardDrag,
  getPointerDragTarget,
  shouldPreferSidebarStatusDropTarget
} from './status-target'
import {
  NOOP_WORKSPACE_BOARD_DRAG_PREVIEW_CALLBACK,
  type ShouldShowWorkspaceBoardDropIndicator,
  type WorktreeDropCommitContext
} from './drop-commit-context'
import type { WorktreeLift } from './lifted-workspace-rows'
import {
  applyWorktreeDropPreview,
  applyWorktreeLineageDropPreview,
  clearWorktreeDropPreview,
  updateLatestWorktreeStatusDropTarget,
  type WorktreePointerDrag,
  type WorktreeRowDragState,
  type WorktreeSidebarLineageDropTarget
} from './row-state'
import {
  WORKSPACE_BOARD_DRAG_PREVIEW_DWELL_MS,
  isPointerOutsideViewport,
  resolveWorktreeDropTarget
} from './worktree-drop-target'

const REORDER_INTENT_DELAY_MS = 160
const BOARD_FALLBACK_KEEP_DISTANCE_PX = 6

export type WorktreePointerDragFrameArgs = {
  drag: WorktreePointerDrag
  ctx: WorktreeDropCommitContext
  workspaceBoardOpen: boolean
  onWorkspaceBoardDragPreviewStart: () => void
  onWorkspaceBoardDragPreviewCancel?: () => void
  shouldShowWorkspaceBoardDropIndicator: ShouldShowWorkspaceBoardDropIndicator
  setWorktreeDragState: React.Dispatch<React.SetStateAction<WorktreeRowDragState>>
  setWorktreeLift: React.Dispatch<React.SetStateAction<WorktreeLift | null>>
  setDragOverStatus: (status: WorkspaceStatus | null) => void
  setPinDragOver: (pinDragOver: boolean) => void
  onPlaced?: () => void
  now?: () => number
}

export function clearBoardPreviewTriggerDwell(drag: WorktreePointerDrag): void {
  if (drag.boardPreviewTriggerTimerId != null) {
    window.clearTimeout(drag.boardPreviewTriggerTimerId)
    drag.boardPreviewTriggerTimerId = null
  }
  drag.boardPreviewTriggerHoverStartedAt = null
}

function clearBoardDropTracking(drag: WorktreePointerDrag): void {
  drag.latestBoardDropTarget = null
  drag.latestBoardElement = null
  clearWorkspaceKanbanSidebarDropTargetVisual()
}

function cancelBoardDragPreviewIfRequested(args: WorktreePointerDragFrameArgs): void {
  const { drag, workspaceBoardOpen, onWorkspaceBoardDragPreviewCancel } = args
  clearBoardDropTracking(drag)
  drag.enteredBoardPreview = false
  if (!workspaceBoardOpen && drag.workspaceBoardDragPreviewRequested) {
    drag.workspaceBoardDragPreviewRequested = false
    onWorkspaceBoardDragPreviewCancel?.()
  }
}

/** Take the cards this target moves out of the list. A single card only ever leaves its slot empty. */
function liftMovingCards(
  { drag, setWorktreeLift }: WorktreePointerDragFrameArgs,
  moving: 'group' | 'all' | 'all-and-slot'
): void {
  if (!isMultiCardDrag(drag)) {
    return
  }
  const identities = moving === 'group' ? drag.reorderUnitDraggedKeys : drag.reorderDraggedKeys
  const slot = moving === 'all-and-slot' ? null : drag.worktreeKey
  setWorktreeLift((shown) =>
    shown?.identities === identities && shown.slot === slot ? shown : { identities, slot }
  )
}

function showStatusHoverWithoutInsertionLine(
  args: WorktreePointerDragFrameArgs,
  target: WorktreeSidebarLineageDropTarget
): void {
  const { drag, ctx } = args
  const statusDrop = target.status
    ? ctx.computeWorktreeStatusDrop({
        pointerY: drag.currentY,
        status: target.status,
        draggedKeys: drag.reorderDraggedKeys
      })
    : null
  updateLatestWorktreeStatusDropTarget(drag, target, statusDrop)
  liftMovingCards(args, target.isPinDrop ? 'all-and-slot' : target.status ? 'all' : 'group')
  if (statusDrop) {
    clearWorkspaceKanbanSidebarDropTargetVisual()
    args.setDragOverStatus(null)
    args.setPinDragOver(false)
    args.setWorktreeDragState((prev) =>
      applyWorktreeDropPreview(prev, statusDrop, {
        pointerY: drag.currentY,
        matchPointerY: true
      })
    )
    return
  }
  args.setDragOverStatus(target.status)
  args.setPinDragOver(target.isPinDrop)
  args.setWorktreeDragState((prev) =>
    clearWorktreeDropPreview(prev, { pointerY: drag.currentY, matchPointerY: true })
  )
}

function clearInsertionLine(args: WorktreePointerDragFrameArgs): void {
  args.setDragOverStatus(null)
  args.setPinDragOver(false)
  args.setWorktreeDragState((prev) =>
    clearWorktreeDropPreview(prev, { pointerY: args.drag.currentY, matchPointerY: true })
  )
}

/** A card that changed group mid-drag has no slot to go back to, but can still leave this window. */
function loseListPlace(args: WorktreePointerDragFrameArgs): void {
  const { drag, ctx } = args
  const listed = ctx
    .getWorktreeDragGroups()
    .some(({ worktreeIds }) => worktreeIds.includes(drag.worktreeKey))
  if (!listed || !window.api?.ownership?.dropTarget) {
    ctx.clearWorktreeDrag()
    return
  }
  drag.windowOnly = true
  clearBoardPreviewTriggerDwell(drag)
  cancelBoardDragPreviewIfRequested(args)
  clearNativeChatDropTargetHighlight()
  clearInsertionLine(args)
}

export function flushWorktreePointerDragFrame(args: WorktreePointerDragFrameArgs): void {
  placeWorktreePointerDrag(args)
  args.onPlaced?.()
}

function placeWorktreePointerDrag(args: WorktreePointerDragFrameArgs): void {
  const { drag, ctx } = args
  drag.frameId = null
  if (!drag.active || !drag.preview) {
    return
  }
  delete drag.preview.dataset.worktreeSidebarNesting
  updateSidebarDragPreviewPosition({
    preview: drag.preview,
    pointerX: drag.currentX,
    pointerY: drag.currentY,
    offsetX: drag.previewOffsetX,
    offsetY: drag.previewOffsetY
  })
  if (drag.outside || isPointerOutsideViewport(drag.currentX, drag.currentY)) {
    clearBoardPreviewTriggerDwell(drag)
    drag.reorderIntent = null
    drag.latestStatusDropTarget = null
    cancelBoardDragPreviewIfRequested(args)
    clearNativeChatDropTargetHighlight()
    clearInsertionLine(args)
    return
  }
  if (drag.windowOnly) {
    clearBoardPreviewTriggerDwell(drag)
    clearNativeChatDropTargetHighlight()
    return
  }
  if (!ctx.refreshWorktreeDragSession()) {
    loseListPlace(args)
    return
  }

  const dropTarget = resolveWorktreeDropTarget({
    x: drag.currentX,
    y: drag.currentY,
    drag,
    sidebarElement: ctx.scrollRef.current,
    allowBoardFallback: false
  })

  switch (dropTarget.kind) {
    case 'outside':
      clearBoardPreviewTriggerDwell(drag)
      drag.reorderIntent = null
      drag.latestStatusDropTarget = null
      cancelBoardDragPreviewIfRequested(args)
      clearNativeChatDropTargetHighlight()
      clearInsertionLine(args)
      return
    case 'window-only':
      clearBoardPreviewTriggerDwell(drag)
      clearNativeChatDropTargetHighlight()
      return
    case 'chat':
      clearBoardPreviewTriggerDwell(drag)
      cancelBoardDragPreviewIfRequested(args)
      setNativeChatDropTargetHighlight(dropTarget.target.highlightElement)
      drag.reorderIntent = null
      drag.latestStatusDropTarget = null
      clearInsertionLine(args)
      liftMovingCards(args, 'all')
      return
    case 'board-pin':
    case 'board-lane':
      clearBoardPreviewTriggerDwell(drag)
      clearNativeChatDropTargetHighlight()
      drag.enteredBoardPreview = true
      applyWorkspaceKanbanSidebarDropTargetVisual({
        board: dropTarget.boardElement,
        target: dropTarget.target,
        shouldShowDropIndicator: (target) =>
          Boolean(
            target.status &&
            args.shouldShowWorkspaceBoardDropIndicator(
              drag.reorderDraggedIds,
              target.status,
              drag.draggedCopies
            )
          )
      })
      drag.latestBoardDropTarget = {
        target: dropTarget.target,
        x: drag.currentX,
        y: drag.currentY
      }
      drag.latestBoardElement = dropTarget.boardElement
      drag.reorderIntent = null
      drag.latestStatusDropTarget = null
      clearInsertionLine(args)
      liftMovingCards(args, 'all')
      return
    case 'board-surface':
      clearBoardPreviewTriggerDwell(drag)
      clearNativeChatDropTargetHighlight()
      drag.enteredBoardPreview = true
      clearWorkspaceKanbanSidebarDropTargetVisual()
      if (
        drag.latestBoardDropTarget &&
        (drag.latestBoardElement !== dropTarget.boardElement ||
          Math.hypot(
            drag.currentX - drag.latestBoardDropTarget.x,
            drag.currentY - drag.latestBoardDropTarget.y
          ) > BOARD_FALLBACK_KEEP_DISTANCE_PX)
      ) {
        drag.latestBoardDropTarget = null
        drag.latestBoardElement = null
      }
      drag.reorderIntent = null
      drag.latestStatusDropTarget = null
      clearInsertionLine(args)
      liftMovingCards(args, 'all')
      return
    case 'board-trigger':
      clearNativeChatDropTargetHighlight()
      clearBoardDropTracking(drag)
      drag.reorderIntent = null
      drag.latestStatusDropTarget = null
      clearInsertionLine(args)
      if (
        !args.workspaceBoardOpen &&
        !drag.workspaceBoardDragPreviewRequested &&
        !hasWorkspaceKanbanSidebarDropBoard() &&
        args.onWorkspaceBoardDragPreviewStart !== NOOP_WORKSPACE_BOARD_DRAG_PREVIEW_CALLBACK
      ) {
        const currentNow = args.now?.() ?? performance.now()
        if (drag.boardPreviewTriggerHoverStartedAt == null) {
          drag.boardPreviewTriggerHoverStartedAt = currentNow
        }
        const elapsed = currentNow - drag.boardPreviewTriggerHoverStartedAt
        if (elapsed >= WORKSPACE_BOARD_DRAG_PREVIEW_DWELL_MS) {
          clearBoardPreviewTriggerDwell(drag)
          drag.workspaceBoardDragPreviewRequested = true
          args.onWorkspaceBoardDragPreviewStart()
        } else if (drag.boardPreviewTriggerTimerId == null) {
          drag.boardPreviewTriggerTimerId = window.setTimeout(
            () => {
              drag.boardPreviewTriggerTimerId = null
              if (drag.active) {
                flushWorktreePointerDragFrame(args)
              }
            },
            Math.max(0, WORKSPACE_BOARD_DRAG_PREVIEW_DWELL_MS - elapsed)
          )
        }
      }
      return
    case 'none':
      clearBoardPreviewTriggerDwell(drag)
      clearNativeChatDropTargetHighlight()
      if (drag.enteredBoardPreview) {
        cancelBoardDragPreviewIfRequested(args)
      } else {
        clearBoardDropTracking(drag)
      }
      drag.reorderIntent = null
      drag.latestStatusDropTarget = null
      clearInsertionLine(args)
      return
    case 'sidebar':
      clearBoardPreviewTriggerDwell(drag)
      clearNativeChatDropTargetHighlight()
      if (drag.enteredBoardPreview) {
        cancelBoardDragPreviewIfRequested(args)
      } else {
        clearBoardDropTracking(drag)
      }
      break
  }

  if (isBackAtDragStart(drag.start, drag.currentY, ctx.scrollRef.current)) {
    drag.reorderIntent = null
    drag.latestStatusDropTarget = null
    clearInsertionLine(args)
    args.setWorktreeLift(null)
    return
  }

  const preferredStatusTarget = getPointerDragTarget(drag, ctx, drag.currentX, drag.currentY)

  const lineageParentIdentity = preferredStatusTarget.lineageParentIdentity
  if (lineageParentIdentity) {
    drag.reorderIntent = null
    liftMovingCards(args, 'all')
    updateLatestWorktreeStatusDropTarget(drag, preferredStatusTarget, null)
    clearWorkspaceKanbanSidebarDropTargetVisual()
    drag.preview.dataset.worktreeSidebarNesting = 'true'
    updateSidebarDragPreviewPosition({
      preview: drag.preview,
      pointerX: drag.currentX,
      pointerY: drag.currentY,
      offsetX: drag.previewOffsetX,
      offsetY: drag.previewOffsetY
    })
    args.setDragOverStatus(null)
    args.setPinDragOver(false)
    args.setWorktreeDragState((prev) =>
      applyWorktreeLineageDropPreview(prev, lineageParentIdentity, drag.currentY)
    )
    return
  }
  if (
    shouldPreferSidebarStatusDropTarget({
      sourceGroupKey: drag.sourceGroupKey,
      target: preferredStatusTarget,
      workspaceStatuses: ctx.workspaceStatuses
    })
  ) {
    drag.reorderIntent = null
    showStatusHoverWithoutInsertionLine(args, preferredStatusTarget)
    return
  }

  const drop = ctx.computeWorktreeDrop(drag.currentY)
  if (!drop) {
    drag.reorderIntent = null
    showStatusHoverWithoutInsertionLine(args, preferredStatusTarget)
    return
  }
  // Let the pointer cross a reorder gutter into the card before moving its target.
  let intent = drag.reorderIntent
  if (!intent || (intent.dropIndex !== drop.dropIndex && intent.pointerY !== drag.currentY)) {
    intent = {
      dropIndex: drop.dropIndex,
      pointerY: drag.currentY,
      startedAt: performance.now()
    }
  } else {
    // Autoscroll changes slots beneath a stationary pointer without renewing intent.
    intent.dropIndex = drop.dropIndex
    intent.pointerY = drag.currentY
  }
  drag.reorderIntent = intent
  if (performance.now() - intent.startedAt < REORDER_INTENT_DELAY_MS) {
    drag.latestStatusDropTarget = null
    args.setWorktreeDragState((prev) =>
      clearWorktreeDropPreview(prev, {
        pointerY: drag.currentY,
        preserveOffsets: true
      })
    )
    drag.frameId = window.requestAnimationFrame(() => flushWorktreePointerDragFrame(args))
    return
  }
  drag.latestStatusDropTarget = null
  liftMovingCards(args, 'group')
  clearWorkspaceKanbanSidebarDropTargetVisual()
  args.setDragOverStatus(null)
  args.setPinDragOver(false)
  args.setWorktreeDragState((prev) =>
    applyWorktreeDropPreview(prev, drop, { pointerY: drag.currentY, matchPointerY: true })
  )
}
