import type { RefObject } from 'react'
import type { DragEndEvent } from '@dnd-kit/core'
import { useAppStore } from '../../../store/index'
import type {
  TabDragActivationSnapshot,
  TabSplitDirection
} from '../../../store/slices/tabs/tabs-slice-contract'
import { mirrorWebRuntimeTabMove } from '../../../runtime/web-session-tabs-sync/placement/web-runtime-tab-move-mirror'
import { resolveTabInsertion } from './tab-insertion'
import { resolveSourceGroupRestoreOnDrop } from './tab-drag-preview-target'
import { getDragPointer } from './tab-drag-pointer'
import {
  resolveActivePaneColumnSplitTarget,
  type TabGroupPanelGeometrySnapshot
} from './tab-group-panel-split-target'
import { isPaneDropData, isTabDragData, type TabDragItemData } from './tab-drag-data'
import {
  dropTabThroughLayoutOwner,
  reorderTabInGroup,
  type TabDrop
} from '../../../runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import {
  holdTabDropThroughLayoutOwner,
  type HeldTabDragEnd
} from '../../../runtime/workspace-layout/commands/tab-drag-layout-owner-hold'
import { moveTabToGroup } from '../../tab-bar/pane-actions/tab-move-to-pane-column'
import {
  readHomeBotLookup,
  reconciledTabOrder
} from '@/lib/workspace/tabs/order/bot-home-tab-order'
import { withBotHomeFirstTabIds } from '@/lib/workspace/tabs/order/pinned-home-order'
import {
  reorderWithinDisplayedOrder,
  storedIndexForDisplayedDrop
} from './tab-drop-displayed-order'
import { tabReferenceToken } from '../../../../../shared/native-chat/tab-reference/native-chat-tab-reference'
import {
  clearNativeChatDropTargetHighlight,
  insertTextIntoChatDropTarget,
  resolveChatDropTargetAtPoint
} from '../../native-chat/drop/native-chat-external-drop'
import { activateWorkspaceTabById } from '../../native-chat/tab-reference/native-chat-tab-lookup'
import { nativeChatComposerScopeDestination } from '../../../store/native-chat/mounted-composers/native-chat-composer-destination'

type AppState = ReturnType<typeof useAppStore.getState>

export type ResolvedTabDragDrop = {
  activeData: TabDragItemData
  targetGroupId: string
  drop: TabDrop
}

type ResolvedChatDrop = {
  activeData: TabDragItemData
  chatTarget: NonNullable<ReturnType<typeof resolveChatDropTargetAtPoint>>
}

function resolveTabDragOutcome(
  event: DragEndEvent,
  worktreeId: string,
  dragGeometryRef: RefObject<TabGroupPanelGeometrySnapshot | null>
): { chat: ResolvedChatDrop } | { layout: ResolvedTabDragDrop } | null {
  const activeData = event.active.data.current
  const overData = event.over?.data.current
  if (!isTabDragData(activeData) || activeData.worktreeId !== worktreeId) {
    return null
  }

  const state = useAppStore.getState()
  const paneColumnSplit = resolveActivePaneColumnSplitTarget({
    event,
    groupsByWorktree: state.groupsByWorktree,
    layoutByWorktree: state.layoutByWorktree,
    worktreeId,
    getDragPointer,
    geometry: dragGeometryRef.current
  })
  const pointer = getDragPointer(event)
  const chatTarget = pointer
    ? resolveChatDropTargetAtPoint(pointer.x, pointer.y, {
        allowTabStrip: false,
        excludeTabId: activeData.unifiedTabId
      })
    : null
  if (chatTarget && (chatTarget.inComposer || !paneColumnSplit)) {
    return { chat: { activeData, chatTarget } }
  }
  if (paneColumnSplit) {
    const direction: TabSplitDirection = paneColumnSplit.zone
    return {
      layout: {
        activeData,
        targetGroupId: paneColumnSplit.groupId,
        drop: {
          kind: 'split',
          tabId: activeData.unifiedTabId,
          groupId: paneColumnSplit.groupId,
          direction
        }
      }
    }
  }

  if (!event.over) {
    return null
  }

  if (isTabDragData(overData)) {
    if (activeData.unifiedTabId === overData.unifiedTabId) {
      return null
    }
    const targetGroup = (state.groupsByWorktree[worktreeId] ?? []).find(
      (group) => group.id === overData.groupId
    )
    if (!targetGroup) {
      return null
    }
    // Recompute insertion side at drop so the destination matches the drawn bar without stale closure state.
    const insertion = resolveTabInsertion(event, isTabDragData, getDragPointer)
    if (!insertion) {
      return null
    }

    // Resolve the gap in drawn order, but move only the dragged tab in the stored order.
    const groupTabs = (state.unifiedTabsByWorktree[worktreeId] ?? []).filter(
      (tab) => tab.groupId === targetGroup.id
    )
    const storedOrder = reconciledTabOrder(targetGroup.tabOrder, groupTabs)
    const displayedOrder = withBotHomeFirstTabIds(
      storedOrder,
      groupTabs,
      readHomeBotLookup(worktreeId)
    )
    const afterHome = overData.fixedFirst && insertion.unifiedTabId === overData.unifiedTabId

    if (activeData.groupId === overData.groupId) {
      const nextOrder = reorderWithinDisplayedOrder(
        displayedOrder,
        activeData.unifiedTabId,
        insertion.unifiedTabId,
        insertion.side,
        storedOrder,
        afterHome
      )
      if (!nextOrder) {
        return null
      }
      return {
        layout: {
          activeData,
          targetGroupId: overData.groupId,
          drop: {
            kind: 'reorder',
            tabId: activeData.unifiedTabId,
            groupId: overData.groupId,
            tabOrder: nextOrder
          }
        }
      }
    }
    return {
      layout: {
        activeData,
        targetGroupId: overData.groupId,
        drop: {
          kind: 'move',
          tabId: activeData.unifiedTabId,
          groupId: overData.groupId,
          index: storedIndexForDisplayedDrop(
            targetGroup.tabOrder,
            displayedOrder,
            insertion.unifiedTabId,
            insertion.side,
            afterHome
          )
        }
      }
    }
  }

  if (isPaneDropData(overData) && activeData.groupId !== overData.groupId) {
    return {
      layout: {
        activeData,
        targetGroupId: overData.groupId,
        drop: { kind: 'move', tabId: activeData.unifiedTabId, groupId: overData.groupId }
      }
    }
  }

  return null
}

/** Resolve the drag-end event into a concrete split, reorder, or cross-group move; null on no-op. */
export function resolveTabDragDrop({
  event,
  worktreeId,
  dragGeometryRef
}: {
  event: DragEndEvent
  worktreeId: string
  dragGeometryRef: RefObject<TabGroupPanelGeometrySnapshot | null>
}): ResolvedTabDragDrop | null {
  const outcome = resolveTabDragOutcome(event, worktreeId, dragGeometryRef)
  return outcome && 'layout' in outcome ? outcome.layout : null
}

/** Send a main-owned drag drop and hold drag-end state until its frame flushes; null if not held. */
export function tryHoldMainOwnedTabDragDrop({
  event,
  worktreeId,
  dragGeometryRef,
  snapshot,
  onFrame,
  onSettled
}: {
  event: DragEndEvent
  worktreeId: string
  dragGeometryRef: RefObject<TabGroupPanelGeometrySnapshot | null>
  snapshot: TabDragActivationSnapshot | null
  onFrame: () => void
  onSettled: HeldTabDragEnd['onSettled']
}): { resolved: ResolvedTabDragDrop; cancelWait: () => void } | null {
  const resolved = resolveTabDragDrop({ event, worktreeId, dragGeometryRef })
  if (!resolved) {
    return null
  }
  clearNativeChatDropTargetHighlight()
  const cancelWait = holdTabDropThroughLayoutOwner(worktreeId, resolved.drop, {
    snapshot,
    onFrame,
    onSettled
  })
  return cancelWait ? { resolved, cancelWait } : null
}

/** Commit splits/reorders/moves through the layout owner or window path, then finish or restore the drag snapshot. */
export function commitTabDragDrop({
  event,
  worktreeId,
  dragGeometryRef,
  dropUnifiedTab,
  finishDrag
}: {
  event: DragEndEvent
  worktreeId: string
  dragGeometryRef: RefObject<TabGroupPanelGeometrySnapshot | null>
  dropUnifiedTab: AppState['dropUnifiedTab']
  finishDrag: (restoreSnapshot: boolean, activeData?: TabDragItemData) => void
}): void {
  clearNativeChatDropTargetHighlight()
  const outcome = resolveTabDragOutcome(event, worktreeId, dragGeometryRef)
  if (!outcome) {
    finishDrag(true)
    return
  }
  if ('chat' in outcome) {
    const { activeData, chatTarget } = outcome.chat
    insertTextIntoChatDropTarget(
      chatTarget,
      tabReferenceToken({ tabId: activeData.unifiedTabId, label: activeData.label })
    )
    finishDrag(true)
    if (chatTarget.unifiedTabId) {
      const targetGroup = (useAppStore.getState().groupsByWorktree[worktreeId] ?? []).find(
        (group) => group.tabOrder.includes(chatTarget.unifiedTabId!)
      )
      if (targetGroup && targetGroup.activeTabId !== chatTarget.unifiedTabId) {
        activateWorkspaceTabById(chatTarget.unifiedTabId)
      }
    }
    nativeChatComposerScopeDestination(chatTarget.scopeKey)?.focus({ glow: true })
    return
  }

  const { activeData, targetGroupId, drop } = outcome.layout
  let shouldRestorePreDragActivation = true
  const finishLayoutDrop = (): void =>
    finishDrag(
      shouldRestorePreDragActivation,
      resolveSourceGroupRestoreOnDrop(activeData, targetGroupId, shouldRestorePreDragActivation)
    )

  if (drop.kind === 'split') {
    // End the drag now; main’s answer draws the requested pane placement.
    if (dropTabThroughLayoutOwner(worktreeId, drop)) {
      finishDrag(true)
      return
    }
    if (dropUnifiedTab(drop.tabId, { groupId: drop.groupId, splitDirection: drop.direction })) {
      shouldRestorePreDragActivation = false
      mirrorWebRuntimeTabMove({
        kind: 'split',
        worktreeId,
        tabId: drop.tabId,
        targetGroupId: drop.groupId,
        splitDirection: drop.direction
      })
    }
    finishLayoutDrop()
    return
  }

  if (drop.kind === 'reorder') {
    if (reorderTabInGroup(worktreeId, drop)) {
      finishDrag(true)
      return
    }
    finishLayoutDrop()
    return
  }

  const moved = moveTabToGroup(
    {
      worktreeId,
      unifiedTabId: drop.tabId,
      groupId: drop.groupId,
      ...(drop.index === undefined ? {} : { index: drop.index })
    },
    dropUnifiedTab
  )
  if (moved === 'owner') {
    finishDrag(true)
    return
  }
  if (moved) {
    shouldRestorePreDragActivation = false
  }
  finishLayoutDrop()
}
