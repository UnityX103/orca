// @vitest-environment happy-dom

import type { DragEndEvent } from '@dnd-kit/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cloneDefaultWorkspaceStatuses } from '#shared/workspace/status/workspace-statuses'
import { tabReferenceToken } from '#shared/native-chat/tab-reference/native-chat-tab-reference'
import type { Worktree } from '#shared/worktree/types'
import { useAppStore } from '@/store/index'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  clearNativeChatDropTargetHighlight,
  resolveChatDropTargetAtPoint
} from '../../../native-chat/drop/native-chat-external-drop'
import { clearWorkspaceKanbanSidebarDropTargetVisual } from '../../workspace-board/drag/workspace-kanban-sidebar-drop'
import { commitTabDragDrop } from '../../../tab-group/drag/tab-drag-drop-commit'
import type { WorktreeDropCommitContext } from './drop-commit-context'
import { flushWorktreePointerDragFrame } from './pointer-flush'
import { commitWorktreePointerDrop } from './pointer-commit'
import type { WorktreePointerDrag } from './row-state'
import {
  WORKSPACE_BOARD_DRAG_PREVIEW_DWELL_MS,
  resolveWorktreeDropTarget
} from './worktree-drop-target'

const statuses = cloneDefaultWorkspaceStatuses()

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({})
  } as DOMRect
}

function mockElementRect(element: HTMLElement, rect: DOMRect): void {
  Object.defineProperty(element, 'getBoundingClientRect', {
    configurable: true,
    value: () => rect
  })
}

function makeWorktree(overrides: Partial<Worktree> & { id: string; path: string }): Worktree {
  return {
    repoId: 'repo-1',
    branch: 'main',
    hostId: 'local',
    workspaceStatus: 'todo',
    ...overrides
  } as Worktree
}

function createChatDom(scopeKey: string): {
  chatRoot: HTMLDivElement
  composerScope: HTMLDivElement
  composerInput: HTMLDivElement
} {
  const groupBody = document.createElement('div')
  groupBody.dataset.tabGroupBodyId = 'group-1'
  groupBody.dataset.worktreeId = 'wt-1'
  const chatRoot = document.createElement('div')
  chatRoot.dataset.nativeChatRoot = 'true'
  const composerScope = document.createElement('div')
  composerScope.dataset.nativeChatComposerScope = scopeKey
  const composerInput = document.createElement('div')
  composerScope.appendChild(composerInput)
  chatRoot.appendChild(composerScope)
  groupBody.appendChild(chatRoot)
  document.body.appendChild(groupBody)
  return { chatRoot, composerScope, composerInput }
}

function createBoardDom(options?: {
  state?: 'open' | 'closed'
  dragPreview?: boolean
  fullLaneIds?: string[]
  renderedCardIds?: string[]
}): {
  sheet: HTMLDivElement
  board: HTMLDivElement
  pinTarget: HTMLDivElement
  lane: HTMLDivElement
  laneCard: HTMLDivElement | null
} {
  const sheet = document.createElement('div')
  sheet.dataset.workspaceBoardSheet = ''
  sheet.dataset.state = options?.state ?? 'open'
  if (options?.dragPreview) {
    sheet.dataset.workspaceBoardDragPreview = 'true'
  }
  mockElementRect(sheet, makeRect(260, 40, 500, 680))

  const board = document.createElement('div')
  board.dataset.workspaceBoardSelectionSurface = ''
  mockElementRect(board, makeRect(260, 40, 500, 680))

  const pinTarget = document.createElement('div')
  pinTarget.dataset.workspacePinDropTarget = ''
  mockElementRect(pinTarget, makeRect(270, 50, 480, 40))

  const lane = document.createElement('div')
  lane.dataset.workspaceStatusDropTarget = ''
  lane.dataset.workspaceStatus = 'in-progress'
  if (options?.fullLaneIds) {
    lane.dataset.workspaceLaneFullIds = options.fullLaneIds.join('\0')
  }
  mockElementRect(lane, makeRect(270, 100, 220, 560))

  let laneCard: HTMLDivElement | null = null
  const renderedIds = options?.renderedCardIds ?? []
  renderedIds.forEach((id, index) => {
    const card = document.createElement('div')
    card.dataset.workspaceBoardCardId = id
    card.dataset.workspaceBoardCardIndex = String(index)
    Object.defineProperty(card, 'offsetParent', { configurable: true, value: lane })
    mockElementRect(card, makeRect(280, 120 + index * 80, 200, 60))
    lane.appendChild(card)
    if (index === 0) {
      laneCard = card
    }
  })

  board.appendChild(pinTarget)
  board.appendChild(lane)
  sheet.appendChild(board)
  document.body.appendChild(sheet)
  return { sheet, board, pinTarget, lane, laneCard }
}

function createDrag(
  worktrees: Worktree[],
  overrides?: Partial<WorktreePointerDrag>
): WorktreePointerDrag {
  const sourceRow = document.createElement('div')
  const preview = document.createElement('div')
  preview.dataset.worktreeSidebarDragPreview = 'true'
  preview.style.pointerEvents = 'none'
  document.body.appendChild(sourceRow)
  document.body.appendChild(preview)

  const primary = worktrees[0]!
  const copied = worktrees.map((wt) => ({
    id: wt.id,
    hostId: wt.hostId ?? 'local',
    key: `${wt.hostId ?? 'local'}::${wt.id}`
  }))

  return {
    pointerId: 1,
    pointerType: 'mouse',
    aliasedPointerId: null,
    ignoredPenPointerIds: new Set(),
    sourceRow,
    startX: 100,
    startY: 120,
    start: { y: 120, scrollTop: 0, scrolled: 0 },
    currentX: 100,
    currentY: 120,
    worktreeId: primary.id,
    worktreeKey: copied[0]!.key,
    draggedIds: worktrees.map((wt) => wt.id),
    pickedCopies: copied,
    draggedCopies: copied,
    reorderDraggedIds: worktrees.map((wt) => wt.id),
    reorderDraggedKeys: copied.map((c) => c.key),
    reorderUnitDraggedKeys: copied.map((c) => c.key),
    sourceGroupKey: 'todo',
    rects: [],
    active: true,
    preview,
    previewOffsetX: 10,
    previewOffsetY: 10,
    workspaceBoardDragPreviewRequested: false,
    enteredBoardPreview: false,
    boardPreviewTriggerHoverStartedAt: null,
    boardPreviewTriggerTimerId: null,
    frameId: null,
    reorderIntent: null,
    latestBoardDropTarget: null,
    latestBoardElement: null,
    latestStatusDropTarget: null,
    ...overrides
  }
}

function createCommitContext(
  sidebar: HTMLDivElement | null,
  refresh = true
): {
  ctx: WorktreeDropCommitContext
  spies: {
    clearWorktreeDrag: ReturnType<typeof vi.fn>
    onPinWorktrees: ReturnType<typeof vi.fn>
    onMoveWorktreesToStatus: ReturnType<typeof vi.fn>
    onMoveWorktreesToStatusAtIndex: ReturnType<typeof vi.fn>
    onReorderWorktrees: ReturnType<typeof vi.fn>
  }
} {
  const spies = {
    clearWorktreeDrag: vi.fn(),
    onPinWorktrees: vi.fn(),
    onMoveWorktreesToStatus: vi.fn(),
    onMoveWorktreesToStatusAtIndex: vi.fn(),
    onReorderWorktrees: vi.fn()
  }
  const ctx: WorktreeDropCommitContext = {
    scrollRef: { current: sidebar },
    workspaceStatuses: statuses,
    getWorktreeDragGroups: () => [{ key: 'todo', worktreeIds: ['local::wt-1'] }],
    getWorktreeDragUnitGroups: () => [
      {
        key: 'todo',
        worktreeIds: ['local::wt-1'],
        units: [{ worktreeId: 'local::wt-1', worktreeIds: ['local::wt-1'] }]
      }
    ],
    computeWorktreeDrop: () => null,
    computeWorktreeStatusDrop: () => null,
    refreshWorktreeDragSession: () => refresh,
    getEligibleLineageDropTarget: (target) => target,
    commitWorktreeLineageParentDrop: () => false,
    clearReorderedWorktreeParents: vi.fn(),
    clearWorktreeDrag: spies.clearWorktreeDrag,
    onMoveWorktreesToStatus: spies.onMoveWorktreesToStatus,
    onMoveWorktreesToStatusAtIndex: spies.onMoveWorktreesToStatusAtIndex,
    onReorderWorktrees: spies.onReorderWorktrees,
    onPinWorktrees: spies.onPinWorktrees
  }
  return { ctx, spies }
}

describe('worktree single drop-target classifier & occlusion-aware drops', () => {
  const originalElementsFromPoint = document.elementsFromPoint
  const originalElementFromPoint = document.elementFromPoint
  const originalStoreState = useAppStore.getState()
  const scopesToClear: string[] = []

  beforeEach(() => {
    document.body.innerHTML = ''
    document.documentElement.removeAttribute('data-worktree-drag-left-window')
    clearNativeChatDropTargetHighlight()
    clearWorkspaceKanbanSidebarDropTargetVisual()
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
  })

  function clearDraft(scope: string): void {
    updateNativeChatComposerDraft(scope, { text: '', images: [] }, 'immediate')
  }

  afterEach(() => {
    vi.useRealTimers()
    clearNativeChatDropTargetHighlight()
    clearWorkspaceKanbanSidebarDropTargetVisual()
    for (const scope of scopesToClear.splice(0)) {
      clearDraft(scope)
    }
    useAppStore.setState(originalStoreState)
    document.elementsFromPoint = originalElementsFromPoint
    document.elementFromPoint = originalElementFromPoint
    document.body.innerHTML = ''
  })

  function setHitStack(elements: Element[]): void {
    document.elementsFromPoint = vi.fn(() => elements)
    document.elementFromPoint = vi.fn(() => elements[0] ?? null)
  }

  it('truncates chat hit-testing at solid board sheets and menus while ignoring drag previews, pointer-events:none, and closing sheets', () => {
    const scopeKey = 'session:occlude-test'
    scopesToClear.push(scopeKey)
    const { chatRoot, composerScope, composerInput } = createChatDom(scopeKey)
    const { sheet, board, lane } = createBoardDom({ state: 'open' })

    const dragPreview = document.createElement('div')
    dragPreview.dataset.worktreeSidebarDragPreview = 'true'
    const nonInteractiveDecorator = document.createElement('div')
    nonInteractiveDecorator.className = 'pointer-events-none'
    const decoratorChild = document.createElement('span')
    nonInteractiveDecorator.appendChild(decoratorChild)
    document.body.append(dragPreview, nonInteractiveDecorator)

    // Board sheet sits above chat: never penetrate to hidden chat.
    setHitStack([
      dragPreview,
      decoratorChild,
      lane,
      board,
      sheet,
      composerInput,
      composerScope,
      chatRoot
    ])
    expect(resolveChatDropTargetAtPoint(400, 300, { allowTabStrip: true })).toBeNull()

    // Popover menu sits above chat: also truncates.
    const menu = document.createElement('div')
    menu.dataset.slot = 'popover-content'
    const menuItem = document.createElement('button')
    menu.appendChild(menuItem)
    document.body.appendChild(menu)
    setHitStack([dragPreview, menuItem, menu, composerInput, composerScope, chatRoot])
    expect(resolveChatDropTargetAtPoint(400, 300, { allowTabStrip: true })).toBeNull()

    // Closing board sheet + drag preview + pointer-events-none decorator pass through to visible chat.
    sheet.dataset.state = 'closed'
    setHitStack([dragPreview, decoratorChild, lane, sheet, composerInput, composerScope, chatRoot])
    const hit = resolveChatDropTargetAtPoint(400, 300, { allowTabStrip: true })
    expect(hit?.kind).toBe('pane')
    expect(hit?.scopeKey).toBe(scopeKey)
    expect(hit?.inComposer).toBe(true)
  })

  it('resolves chat tab-strip targets across agent-session, terminal chatLeaf, and room tabs', () => {
    useAppStore.setState({
      activeWorktreeId: 'wt-1',
      unifiedTabsByWorktree: {
        'wt-1': [
          {
            id: 'tab-agent',
            entityId: 'agent-1',
            groupId: 'g-1',
            contentType: 'agent-session',
            title: 'Agent'
          },
          {
            id: 'tab-term-chat',
            entityId: 'term-1',
            groupId: 'g-1',
            contentType: 'terminal',
            viewMode: 'chat',
            title: 'Terminal Chat'
          },
          {
            id: 'tab-room',
            entityId: 'room-1',
            groupId: 'g-1',
            contentType: 'room',
            title: 'Room'
          }
        ] as unknown as ReturnType<typeof useAppStore.getState>['unifiedTabsByWorktree'][string]
      },
      terminalLayoutsByTabId: {
        'term-1': {
          chatLeafId: '550e8400-e29b-41d4-a716-446655440000'
        } as unknown as ReturnType<typeof useAppStore.getState>['terminalLayoutsByTabId'][string]
      }
    })

    for (const [tabId, expectedScope] of [
      ['tab-agent', 'agent-session:agent-1'],
      ['tab-term-chat', 'term-1:550e8400-e29b-41d4-a716-446655440000'],
      ['tab-room', 'bot-group:room-1']
    ] as const) {
      const tabEl = document.createElement('div')
      tabEl.dataset.unifiedTabId = tabId
      tabEl.dataset.tabWorktreeId = 'wt-1'
      document.body.appendChild(tabEl)
      setHitStack([tabEl])
      const target = resolveChatDropTargetAtPoint(500, 20, { allowTabStrip: true })
      expect(target?.kind).toBe('tab')
      expect(target?.scopeKey).toBe(expectedScope)
      expect(resolveChatDropTargetAtPoint(500, 20, { allowTabStrip: false })).toBeNull()
    }
  })

  it('never opens board preview on sidebar edge crossing; opens only on explicit trigger dwell and cancels on leaving to chat or outside without closing a manually opened board', () => {
    const scopeKey = 'session:preview-flow'
    scopesToClear.push(scopeKey)
    const { chatRoot, composerScope, composerInput } = createChatDom(scopeKey)

    const sidebar = document.createElement('div')
    mockElementRect(sidebar, makeRect(0, 40, 260, 700))
    const trigger = document.createElement('button')
    trigger.dataset.workspaceBoardTrigger = ''
    const railTrigger = document.createElement('button')
    railTrigger.dataset.appRailItem = 'workspaceBoard'
    document.body.append(sidebar, trigger, railTrigger)

    const wt = makeWorktree({ id: 'wt-1', path: '/repos/app-wt-1' })
    const drag = createDrag([wt])
    const { ctx } = createCommitContext(sidebar)
    const onPreviewStart = vi.fn()
    const onPreviewCancel = vi.fn()
    let clock = 1000

    const flush = (workspaceBoardOpen = false) =>
      flushWorktreePointerDragFrame({
        drag,
        ctx,
        workspaceBoardOpen,
        onWorkspaceBoardDragPreviewStart: onPreviewStart,
        onWorkspaceBoardDragPreviewCancel: onPreviewCancel,
        shouldShowWorkspaceBoardDropIndicator: () => true,
        setWorktreeDragState: vi.fn(),
        setWorktreeLift: vi.fn(),
        setDragOverStatus: vi.fn(),
        setPinDragOver: vi.fn(),
        now: () => clock
      })

    // 1. Drag across sidebar edge directly into chat -> highlights chat, never previews board.
    drag.currentX = 500
    drag.currentY = 300
    setHitStack([composerInput, composerScope, chatRoot])
    flush(false)
    expect(onPreviewStart).not.toHaveBeenCalled()
    expect(composerScope.getAttribute('data-native-chat-drop-target')).toBe('true')

    // 2. Brief pass over rail trigger (< dwell) then back to chat -> never previews board.
    drag.currentX = 24
    drag.currentY = 700
    setHitStack([railTrigger])
    flush(false)
    expect(onPreviewStart).not.toHaveBeenCalled()
    clock += WORKSPACE_BOARD_DRAG_PREVIEW_DWELL_MS - 40
    drag.currentX = 500
    drag.currentY = 300
    setHitStack([composerInput, composerScope, chatRoot])
    flush(false)
    expect(onPreviewStart).not.toHaveBeenCalled()

    // 3. Dwell on explicit toolbar trigger >= dwell -> requests board preview once.
    drag.currentX = 220
    drag.currentY = 760
    setHitStack([trigger])
    flush(false)
    expect(onPreviewStart).not.toHaveBeenCalled()
    clock += WORKSPACE_BOARD_DRAG_PREVIEW_DWELL_MS
    flush(false)
    expect(onPreviewStart).toHaveBeenCalledTimes(1)
    expect(drag.workspaceBoardDragPreviewRequested).toBe(true)

    // 4. Mount preview board, enter a lane, then move out to exposed chat -> cancels preview & clears latestBoardDropTarget.
    const { sheet, board, lane } = createBoardDom({ state: 'open', dragPreview: true })
    drag.currentX = 360
    drag.currentY = 260
    setHitStack([lane, board, sheet, composerInput, composerScope, chatRoot])
    flush(false)
    expect(drag.latestBoardDropTarget?.target.status).toBe('in-progress')

    drag.currentX = 950
    drag.currentY = 300
    setHitStack([composerInput, composerScope, chatRoot])
    flush(false)
    expect(onPreviewCancel).toHaveBeenCalledTimes(1)
    expect(drag.latestBoardDropTarget).toBeNull()
    expect(composerScope.getAttribute('data-native-chat-drop-target')).toBe('true')

    // 5. Moving outside window cancels preview and clears chat highlight.
    drag.workspaceBoardDragPreviewRequested = true
    drag.currentX = -20
    drag.currentY = 300
    flush(false)
    expect(onPreviewCancel).toHaveBeenCalledTimes(2)
    expect(composerScope.hasAttribute('data-native-chat-drop-target')).toBe(false)

    // 6. When board is MANUALLY open, moving to exposed chat does NOT cancel/close the manual board.
    onPreviewCancel.mockClear()
    drag.currentX = 950
    drag.currentY = 300
    setHitStack([composerInput, composerScope, chatRoot])
    flush(true)
    expect(onPreviewCancel).not.toHaveBeenCalled()
    expect(composerScope.getAttribute('data-native-chat-drop-target')).toBe('true')
  })

  it('commits worktree drop to visible chat with deduplicated paths and zero metadata writes, and to board lane/pin/surface without modifying chat draft', () => {
    const scopeKey = 'session:commit-isolation'
    scopesToClear.push(scopeKey)
    const { chatRoot, composerScope, composerInput } = createChatDom(scopeKey)

    const wt1 = makeWorktree({ id: 'wt-1', path: '/repos/alpha', hostId: 'local' })
    const wt2 = makeWorktree({ id: 'wt-2', path: '/repos/beta', hostId: 'local' })
    const wt1Dup = makeWorktree({ id: 'wt-1', path: '/repos/alpha', hostId: 'local' })
    useAppStore.setState({
      worktreesByRepo: { 'repo-1': [wt1, wt2] }
    })

    const sidebar = document.createElement('div')
    mockElementRect(sidebar, makeRect(0, 40, 260, 700))
    document.body.appendChild(sidebar)

    // 1. Drop onto exposed chat -> inserts deduplicated paths into real draft, zero metadata writes.
    const chatDrag = createDrag([wt1, wt2, wt1Dup])
    const { ctx: chatCtx, spies: chatSpies } = createCommitContext(sidebar)
    const onBoardCommit = vi.fn()
    const onBoardDrop = vi.fn()
    setHitStack([composerInput, composerScope, chatRoot])
    commitWorktreePointerDrop({
      event: new PointerEvent('pointerup', { clientX: 900, clientY: 300 }),
      drag: chatDrag,
      ctx: chatCtx,
      onWorkspaceBoardDragPreviewCommit: onBoardCommit,
      onDropWorktreesOnWorkspaceBoard: onBoardDrop
    })
    expect(readNativeChatComposerDraft(scopeKey).text).toBe('/repos/alpha /repos/beta ')
    expect(onBoardCommit).not.toHaveBeenCalled()
    expect(onBoardDrop).not.toHaveBeenCalled()
    expect(chatSpies.onPinWorktrees).not.toHaveBeenCalled()
    expect(chatSpies.onMoveWorktreesToStatus).not.toHaveBeenCalled()
    expect(chatSpies.onReorderWorktrees).not.toHaveBeenCalled()

    // 2. Drop onto board lane with search-filtered fullLaneIds -> translates index, keeps draggedCopies, never mutates chat draft.
    clearDraft(scopeKey)
    const { sheet, board, pinTarget, lane, laneCard } = createBoardDom({
      state: 'open',
      fullLaneIds: ['local::hidden-a', 'local::shown-b', 'local::hidden-c'],
      renderedCardIds: ['local::shown-b']
    })
    const laneDrag = createDrag([wt1])
    const { ctx: laneCtx, spies: laneSpies } = createCommitContext(sidebar)
    setHitStack([laneCard!, lane, board, sheet, composerInput, composerScope, chatRoot])
    commitWorktreePointerDrop({
      event: new PointerEvent('pointerup', { clientX: 350, clientY: 180 }),
      drag: laneDrag,
      ctx: laneCtx,
      onWorkspaceBoardDragPreviewCommit: onBoardCommit,
      onDropWorktreesOnWorkspaceBoard: onBoardDrop
    })
    expect(readNativeChatComposerDraft(scopeKey).text).toBe('')
    expect(onBoardCommit).toHaveBeenCalledTimes(1)
    expect(onBoardDrop).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreeIds: ['wt-1'],
        draggedCopies: laneDrag.draggedCopies,
        status: 'in-progress',
        // Below rendered index 0 ('local::shown-b') maps after full-lane index 1 -> full index 2.
        dropIndex: 2
      })
    )
    expect(laneSpies.onPinWorktrees).not.toHaveBeenCalled()

    // 3. Drop onto board pin target -> pins and solidifies without writing status or chat draft.
    onBoardCommit.mockClear()
    onBoardDrop.mockClear()
    const pinDrag = createDrag([wt1])
    const { ctx: pinCtx, spies: pinSpies } = createCommitContext(sidebar)
    setHitStack([pinTarget, board, sheet, composerInput, composerScope, chatRoot])
    commitWorktreePointerDrop({
      event: new PointerEvent('pointerup', { clientX: 350, clientY: 70 }),
      drag: pinDrag,
      ctx: pinCtx,
      onWorkspaceBoardDragPreviewCommit: onBoardCommit,
      onDropWorktreesOnWorkspaceBoard: onBoardDrop
    })
    expect(onBoardCommit).toHaveBeenCalledTimes(1)
    expect(pinSpies.onPinWorktrees).toHaveBeenCalledWith(['wt-1'])
    expect(onBoardDrop).not.toHaveBeenCalled()
    expect(readNativeChatComposerDraft(scopeKey).text).toBe('')

    // 4. Drop onto empty board surface -> solidifies preview only, zero status/pin/chat writes.
    onBoardCommit.mockClear()
    const emptyDrag = createDrag([wt1])
    const { ctx: emptyCtx, spies: emptySpies } = createCommitContext(sidebar)
    setHitStack([board, sheet, composerInput, composerScope, chatRoot])
    commitWorktreePointerDrop({
      event: new PointerEvent('pointerup', { clientX: 700, clientY: 600 }),
      drag: emptyDrag,
      ctx: emptyCtx,
      onWorkspaceBoardDragPreviewCommit: onBoardCommit,
      onDropWorktreesOnWorkspaceBoard: onBoardDrop
    })
    expect(onBoardCommit).toHaveBeenCalledTimes(1)
    expect(onBoardDrop).not.toHaveBeenCalled()
    expect(emptySpies.onPinWorktrees).not.toHaveBeenCalled()
    expect(readNativeChatComposerDraft(scopeKey).text).toBe('')
  })

  it('guards 6px board fallback to the same drag and visible board, while exposed chat and outside/windowOnly always win', () => {
    const scopeKey = 'session:fallback-guard'
    scopesToClear.push(scopeKey)
    const { chatRoot, composerScope, composerInput } = createChatDom(scopeKey)
    const { sheet, board } = createBoardDom({ state: 'open' })
    const wt = makeWorktree({ id: 'wt-1', path: '/repos/alpha' })

    const drag = createDrag([wt], {
      latestBoardElement: board,
      latestBoardDropTarget: {
        target: { status: 'in-progress', isPinDrop: false, dropIndex: 1 },
        x: 755,
        y: 200
      }
    })

    // Within 6px inside the SAME visible board -> fallback resolves board-lane.
    setHitStack([board, sheet])
    const insideFallback = resolveWorktreeDropTarget({
      x: 758,
      y: 200,
      drag,
      sidebarElement: null,
      allowBoardFallback: true
    })
    expect(insideFallback.kind).toBe('board-lane')
    if (insideFallback.kind === 'board-lane') {
      expect(insideFallback.usedFallback).toBe(true)
      expect(insideFallback.target.status).toBe('in-progress')
    }

    // 3px across the board edge onto exposed chat -> exposed chat beats stale latestBoardDropTarget!
    setHitStack([composerInput, composerScope, chatRoot])
    const exposedChat = resolveWorktreeDropTarget({
      x: 758,
      y: 200,
      drag,
      sidebarElement: null,
      allowBoardFallback: true
    })
    expect(exposedChat.kind).toBe('chat')

    // Different board element -> fallback rejected, resolves to board-surface only.
    const otherBoard = document.createElement('div')
    drag.latestBoardElement = otherBoard
    setHitStack([board, sheet])
    const staleBoardFallback = resolveWorktreeDropTarget({
      x: 758,
      y: 200,
      drag,
      sidebarElement: null,
      allowBoardFallback: true
    })
    expect(staleBoardFallback.kind).toBe('board-surface')

    // windowOnly and outside viewport always prevent in-window mutations.
    drag.windowOnly = true
    expect(
      resolveWorktreeDropTarget({
        x: 758,
        y: 200,
        drag,
        sidebarElement: null,
        allowBoardFallback: true
      }).kind
    ).toBe('window-only')

    drag.windowOnly = false
    expect(
      resolveWorktreeDropTarget({
        x: -10,
        y: 200,
        drag,
        sidebarElement: null,
        allowBoardFallback: true
      }).kind
    ).toBe('outside')
  })

  it('preserves tab-to-chat drag with tabReferenceToken and applies occlusion filtering when board covers chat', () => {
    const scopeKey = 'session:tab-drag-regression'
    scopesToClear.push(scopeKey)
    const { chatRoot, composerScope, composerInput } = createChatDom(scopeKey)
    const { sheet, board, lane } = createBoardDom({ state: 'open' })

    const makeTabDragEndEvent = (clientX: number, clientY: number): DragEndEvent =>
      ({
        active: {
          id: 'browser-tab-1',
          data: {
            current: {
              kind: 'tab',
              unifiedTabId: 'browser-tab-1',
              worktreeId: 'wt-1',
              groupId: 'group-1',
              label: 'Docs Page'
            }
          }
        },
        activatorEvent: new PointerEvent('pointerdown', { clientX, clientY }),
        delta: { x: 0, y: 0 },
        over: null
      }) as unknown as DragEndEvent

    const dropUnifiedTab = vi.fn()
    const finishDrag = vi.fn()

    // 1. When board sheet occludes chat, tab drop does NOT penetrate into hidden chat draft.
    setHitStack([lane, board, sheet, composerInput, composerScope, chatRoot])
    commitTabDragDrop({
      event: makeTabDragEndEvent(400, 300),
      worktreeId: 'wt-1',
      dragGeometryRef: { current: null },
      dropUnifiedTab,
      finishDrag
    })
    expect(readNativeChatComposerDraft(scopeKey).text).toBe('')
    expect(finishDrag).toHaveBeenCalledWith(true)

    // 2. When chat is visible (board closed), tab drop inserts tabReferenceToken cleanly.
    sheet.dataset.state = 'closed'
    finishDrag.mockClear()
    setHitStack([composerInput, composerScope, chatRoot])
    commitTabDragDrop({
      event: makeTabDragEndEvent(400, 300),
      worktreeId: 'wt-1',
      dragGeometryRef: { current: null },
      dropUnifiedTab,
      finishDrag
    })
    expect(readNativeChatComposerDraft(scopeKey).text).toBe(
      `${tabReferenceToken({ tabId: 'browser-tab-1', label: 'Docs Page' })} `
    )
    expect(finishDrag).toHaveBeenCalledWith(true)
  })
})
