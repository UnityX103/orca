import type { WorkspaceStatus } from '#shared/worktree/types'
import {
  findTopInteractiveElementAtPoint,
  isPointerEventsNoneOrHidden,
  resolveChatDropTargetAtPoint,
  type NativeChatDropTarget
} from '../../../native-chat/drop/native-chat-external-drop'
import {
  resolveWorkspaceKanbanCardDropCommitTarget,
  type WorkspaceKanbanCardDropTarget
} from '../../workspace-board/drag/workspace-kanban-card-pointer-drag-dom'
import {
  getVisibleWorkspaceKanbanBoardElement,
  getWorkspaceKanbanSidebarDropTarget,
  isWorkspaceKanbanSidebarDropPointInBoard
} from '../../workspace-board/drag/workspace-kanban-sidebar-drop'
import type { WorktreePointerDrag } from './row-state'

export const WORKSPACE_BOARD_TRIGGER_SELECTOR =
  '[data-workspace-board-trigger], [data-app-rail-item="workspaceBoard"]'

export const WORKSPACE_BOARD_DRAG_PREVIEW_DWELL_MS = 180

export type WorktreeDropTarget =
  | { kind: 'outside' }
  | { kind: 'window-only' }
  | { kind: 'chat'; target: NativeChatDropTarget }
  | {
      kind: 'board-pin'
      target: WorkspaceKanbanCardDropTarget & { isPinDrop: true }
      boardElement: HTMLElement
      usedFallback: boolean
    }
  | {
      kind: 'board-lane'
      target: WorkspaceKanbanCardDropTarget & { status: WorkspaceStatus }
      boardElement: HTMLElement
      usedFallback: boolean
    }
  | {
      kind: 'board-surface'
      boardElement: HTMLElement
    }
  | { kind: 'board-trigger' }
  | { kind: 'sidebar' }
  | { kind: 'none' }

export type ResolveWorktreeDropTargetArgs = {
  x: number
  y: number
  drag: Pick<
    WorktreePointerDrag,
    'outside' | 'windowOnly' | 'latestBoardDropTarget' | 'latestBoardElement'
  >
  sidebarElement: HTMLElement | null
  allowBoardFallback: boolean
}

export function isPointerOutsideViewport(x: number, y: number): boolean {
  if (typeof window === 'undefined') {
    return false
  }
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return true
  }
  const { innerWidth, innerHeight } = window
  if (innerWidth <= 0 || innerHeight <= 0) {
    return false
  }
  return x < 0 || x >= innerWidth || y < 0 || y >= innerHeight
}

function isTriggerVisible(trigger: HTMLElement): boolean {
  if (trigger.hidden || trigger.closest('[inert], [aria-hidden="true"]')) {
    return false
  }
  return !isPointerEventsNoneOrHidden(trigger)
}

export function isPointOverVisibleWorkspaceBoardTrigger(x: number, y: number): boolean {
  if (typeof document === 'undefined') {
    return false
  }
  const topInteractive = findTopInteractiveElementAtPoint(x, y)
  if (topInteractive) {
    const trigger = topInteractive.closest<HTMLElement>(WORKSPACE_BOARD_TRIGGER_SELECTOR)
    return trigger !== null && isTriggerVisible(trigger)
  }
  for (const trigger of document.querySelectorAll<HTMLElement>(WORKSPACE_BOARD_TRIGGER_SELECTOR)) {
    if (!isTriggerVisible(trigger)) {
      continue
    }
    const rect = trigger.getBoundingClientRect()
    if (
      rect.width > 0 &&
      rect.height > 0 &&
      x >= rect.left &&
      x <= rect.right &&
      y >= rect.top &&
      y <= rect.bottom
    ) {
      return true
    }
  }
  return false
}

function isPointInSidebarColumn(x: number, sidebarElement: HTMLElement | null): boolean {
  if (!sidebarElement) {
    return false
  }
  const rect = sidebarElement.getBoundingClientRect()
  if (rect.right <= rect.left) {
    return true
  }
  return x >= rect.left && x <= rect.right
}

/**
 * Single drop-target classifier shared by hover preview (`pointer-flush`) and drop commit (`pointer-commit`).
 * Enforces strict priority: outside/windowOnly > visible chat > visible board (+ guarded 6px fallback) >
 * explicit board trigger > sidebar > none.
 */
export function resolveWorktreeDropTarget(args: ResolveWorktreeDropTargetArgs): WorktreeDropTarget {
  const { x, y, drag, sidebarElement, allowBoardFallback } = args

  if (drag.outside || isPointerOutsideViewport(x, y)) {
    return { kind: 'outside' }
  }
  if (drag.windowOnly) {
    return { kind: 'window-only' }
  }

  // Occlusion-aware chat hit-test: returns null when covered by the board sheet or any solid overlay,
  // and beats stale latestBoardDropTarget whenever the chat area is actually exposed.
  const chatTarget = resolveChatDropTargetAtPoint(x, y, { allowTabStrip: true })
  if (chatTarget) {
    return { kind: 'chat', target: chatTarget }
  }

  const boardElement = getVisibleWorkspaceKanbanBoardElement()
  if (boardElement && isWorkspaceKanbanSidebarDropPointInBoard(x, y)) {
    const currentBoardTarget = getWorkspaceKanbanSidebarDropTarget(x, y)
    if (currentBoardTarget.isPinDrop) {
      return {
        kind: 'board-pin',
        target: { ...currentBoardTarget, isPinDrop: true },
        boardElement,
        usedFallback: false
      }
    }
    if (currentBoardTarget.status) {
      return {
        kind: 'board-lane',
        target: { ...currentBoardTarget, status: currentBoardTarget.status },
        boardElement,
        usedFallback: false
      }
    }
    // 6px history fallback is strictly limited to the same drag, same visible board, while still inside it.
    if (
      allowBoardFallback &&
      drag.latestBoardDropTarget &&
      drag.latestBoardElement === boardElement &&
      boardElement.isConnected
    ) {
      const fallbackTarget = resolveWorkspaceKanbanCardDropCommitTarget({
        currentTarget: currentBoardTarget,
        latestTrackedTarget: drag.latestBoardDropTarget,
        x,
        y
      })
      if (fallbackTarget.isPinDrop) {
        return {
          kind: 'board-pin',
          target: { ...fallbackTarget, isPinDrop: true },
          boardElement,
          usedFallback: true
        }
      }
      if (fallbackTarget.status) {
        return {
          kind: 'board-lane',
          target: { ...fallbackTarget, status: fallbackTarget.status },
          boardElement,
          usedFallback: true
        }
      }
    }
    return { kind: 'board-surface', boardElement }
  }

  if (isPointOverVisibleWorkspaceBoardTrigger(x, y)) {
    return { kind: 'board-trigger' }
  }

  if (isPointInSidebarColumn(x, sidebarElement)) {
    return { kind: 'sidebar' }
  }

  return { kind: 'none' }
}
