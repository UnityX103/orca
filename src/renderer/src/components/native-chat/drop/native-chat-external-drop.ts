import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { activateTerminalTabOnOwner } from '@/lib/workspace/tabs/terminal-tab-owner-activation'
import {
  nativeChatComposerScopeDestination,
  nativeChatPrimaryComposer
} from '../../../store/native-chat/mounted-composers/native-chat-composer-destination'
import { requestNativeChatComposerFocus } from '../../../lib/text-input/focus/native-chat-composer-focus-intent'
import { insertNativeChatComposerDraftText } from '../../../store/native-chat/drafts/native-chat-composer-draft-insertion'
import { structuredAgentSessionDraftScopeKey } from '../../../store/native-chat/drafts/native-chat-draft-scope'

const DROP_TARGET_ATTR = 'data-native-chat-drop-target'

const IGNORED_DROP_DECORATOR_SELECTOR = [
  '[data-worktree-sidebar-drag-preview]',
  '[data-workspace-board-card-drag-preview]',
  '[data-workspace-board-card-drop-indicator]',
  '[data-slot="tooltip-content"]'
].join(', ')

const CLOSED_OVERLAY_SELECTOR = [
  '[data-workspace-board-sheet][data-state="closed"]',
  '[data-slot="sheet-content"][data-state="closed"]',
  '[data-slot="dialog-content"][data-state="closed"]',
  '[data-slot="alert-dialog-content"][data-state="closed"]',
  '[data-slot="popover-content"][data-state="closed"]',
  '[data-slot="dropdown-menu-content"][data-state="closed"]',
  '[data-slot="context-menu-content"][data-state="closed"]'
].join(', ')

const CHAT_DROP_BLOCKING_OVERLAY_SELECTOR = [
  '[data-workspace-board-sheet]',
  '[data-workspace-board-selection-surface]',
  '[data-slot="sheet-content"]',
  '[data-slot="sheet-overlay"]',
  '[data-slot="dialog-content"]',
  '[data-slot="dialog-overlay"]',
  '[data-slot="alert-dialog-content"]',
  '[data-slot="alert-dialog-overlay"]',
  '[data-slot="dropdown-menu-content"]',
  '[data-slot="context-menu-content"]',
  '[data-slot="popover-content"]',
  '[data-slot="select-content"]',
  '[data-radix-popper-content-wrapper]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[data-contextual-tour-overlay]',
  '[data-contextual-tour-panel]',
  '[data-sidebar-content-shell]'
].join(', ')

export function isPointerEventsNoneOrHidden(element: Element): boolean {
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(element)
    if (
      style.pointerEvents === 'none' ||
      style.visibility === 'hidden' ||
      style.display === 'none'
    ) {
      return true
    }
  }
  let current: Element | null = element
  while (current) {
    if (current instanceof HTMLElement) {
      if (current.style.pointerEvents === 'auto') {
        return false
      }
      if (
        current.style.pointerEvents === 'none' ||
        current.style.visibility === 'hidden' ||
        current.style.display === 'none'
      ) {
        return true
      }
    }
    if (current.classList.contains('pointer-events-auto')) {
      return false
    }
    if (current.classList.contains('pointer-events-none')) {
      return true
    }
    current = current.parentElement
  }
  return false
}

export function isIgnoredDropDecorator(element: Element): boolean {
  if (element.closest(IGNORED_DROP_DECORATOR_SELECTOR)) {
    return true
  }
  if (element.closest(CLOSED_OVERLAY_SELECTOR)) {
    return true
  }
  if (
    typeof document !== 'undefined' &&
    document.documentElement.hasAttribute('data-worktree-drag-left-window') &&
    element.closest('[data-workspace-board-sheet][data-workspace-board-drag-preview="true"]')
  ) {
    return true
  }
  return isPointerEventsNoneOrHidden(element)
}

/** Return the topmost interactive non-root element at (x, y), skipping drag previews and pointer-events:none layers. */
export function findTopInteractiveElementAtPoint(x: number, y: number): Element | null {
  if (typeof document === 'undefined' || typeof document.elementsFromPoint !== 'function') {
    return null
  }
  for (const element of document.elementsFromPoint(x, y)) {
    if (!(element instanceof Element)) {
      continue
    }
    if (isIgnoredDropDecorator(element)) {
      continue
    }
    if (element === document.body || element === document.documentElement) {
      return null
    }
    return element
  }
  return null
}

type ChatTabDraftTarget = {
  tab: Tab
  worktreeId: string
  scopeKey: string
  chatLeafId?: string
}

export type NativeChatDropTarget =
  | ({
      kind: 'tab'
      highlightElement: HTMLElement
      inComposer: false
      unifiedTabId: string
    } & ChatTabDraftTarget)
  | {
      kind: 'pane'
      highlightElement: HTMLElement
      chatRootElement: HTMLElement
      inComposer: boolean
      scopeKey: string
      worktreeId: string | null
      unifiedTabId: string | null
    }

let highlightedElement: HTMLElement | null = null

export function setNativeChatDropTargetHighlight(element: HTMLElement | null): void {
  if (highlightedElement === element) {
    return
  }
  highlightedElement?.removeAttribute(DROP_TARGET_ATTR)
  highlightedElement = element
  if (element) {
    element.setAttribute(DROP_TARGET_ATTR, 'true')
  }
}

export function clearNativeChatDropTargetHighlight(): void {
  setNativeChatDropTargetHighlight(null)
}

export function resolveChatTabDraftTarget(
  state: Pick<AppState, 'unifiedTabsByWorktree' | 'terminalLayoutsByTabId'>,
  worktreeId: string,
  unifiedTabId: string
): ChatTabDraftTarget | null {
  const tab = (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
    (candidate) => candidate.id === unifiedTabId
  )
  if (!tab) {
    return null
  }
  if (tab.contentType === 'agent-session') {
    return {
      tab,
      worktreeId,
      scopeKey: structuredAgentSessionDraftScopeKey(tab.entityId)
    }
  }
  if (tab.contentType === 'terminal' && tab.viewMode === 'chat') {
    const chatLeafId = state.terminalLayoutsByTabId[tab.entityId]?.chatLeafId
    if (chatLeafId && isTerminalLeafId(chatLeafId)) {
      return {
        tab,
        worktreeId,
        scopeKey: makePaneKey(tab.entityId, chatLeafId),
        chatLeafId
      }
    }
    return null
  }
  if (tab.contentType === 'room') {
    return {
      tab,
      worktreeId,
      scopeKey: `bot-group:${tab.entityId}`
    }
  }
  return null
}

function resolveOwningTabForChatRoot(
  state: Pick<AppState, 'groupsByWorktree'>,
  chatRoot: HTMLElement
): { worktreeId: string | null; unifiedTabId: string | null } {
  const body = chatRoot.closest<HTMLElement>('[data-tab-group-body-id][data-worktree-id]')
  const groupId = body?.dataset.tabGroupBodyId ?? null
  const worktreeId = body?.dataset.worktreeId ?? null
  if (!groupId || !worktreeId) {
    return { worktreeId, unifiedTabId: null }
  }
  const group = (state.groupsByWorktree[worktreeId] ?? []).find(
    (candidate) => candidate.id === groupId
  )
  return { worktreeId, unifiedTabId: group?.activeTabId ?? null }
}

export function resolveChatDropTargetAtPoint(
  x: number,
  y: number,
  options: { allowTabStrip?: boolean; excludeTabId?: string } = {}
): NativeChatDropTarget | null {
  const topElement = findTopInteractiveElementAtPoint(x, y)
  if (!topElement) {
    return null
  }
  const blockingOverlay = topElement.closest<HTMLElement>(CHAT_DROP_BLOCKING_OVERLAY_SELECTOR)
  if (blockingOverlay) {
    const chatRoot = topElement.closest<HTMLElement>('[data-native-chat-root]')
    if (!chatRoot || !blockingOverlay.contains(chatRoot)) {
      return null
    }
  }

  const state = useAppStore.getState()

  if (options.allowTabStrip) {
    const tabElement = topElement.closest<HTMLElement>('[data-unified-tab-id]')
    if (tabElement) {
      const unifiedTabId = tabElement.dataset.unifiedTabId
      const worktreeId = tabElement.dataset.tabWorktreeId || state.activeWorktreeId
      if (!unifiedTabId || !worktreeId) {
        return null
      }
      if (options.excludeTabId && unifiedTabId === options.excludeTabId) {
        return null
      }
      const resolved = resolveChatTabDraftTarget(state, worktreeId, unifiedTabId)
      return resolved
        ? {
            kind: 'tab',
            highlightElement: tabElement,
            inComposer: false,
            unifiedTabId,
            ...resolved
          }
        : null
    }
  }

  const chatRootHit = topElement.closest<HTMLElement>('[data-native-chat-root]')
  if (!chatRootHit) {
    return null
  }
  const scopeEl = topElement.closest<HTMLElement>('[data-native-chat-composer-scope]')
  const composerScopeHit = scopeEl && chatRootHit.contains(scopeEl) ? scopeEl : null

  const primary = nativeChatPrimaryComposer(chatRootHit)
  const fallbackComposerEl =
    composerScopeHit ?? chatRootHit.querySelector<HTMLElement>('[data-native-chat-composer-scope]')
  const scopeKey = primary?.scopeKey ?? fallbackComposerEl?.dataset.nativeChatComposerScope ?? null
  if (!scopeKey) {
    return null
  }
  const owner = resolveOwningTabForChatRoot(state, chatRootHit)
  if (options.excludeTabId && owner.unifiedTabId === options.excludeTabId) {
    return null
  }
  return {
    kind: 'pane',
    highlightElement: fallbackComposerEl ?? chatRootHit,
    chatRootElement: chatRootHit,
    inComposer: composerScopeHit !== null,
    scopeKey,
    worktreeId: owner.worktreeId,
    unifiedTabId: owner.unifiedTabId
  }
}

export function insertTextIntoChatDropTarget(target: NativeChatDropTarget, text: string): boolean {
  if (!text) {
    return false
  }
  insertNativeChatComposerDraftText(target.scopeKey, text, { space: true })

  if (target.kind === 'pane') {
    nativeChatComposerScopeDestination(target.scopeKey)?.focus({ glow: true })
    return true
  }

  const { tab, worktreeId, chatLeafId } = target
  const state = useAppStore.getState()
  if (state.activeWorktreeId !== worktreeId) {
    state.setActiveWorktree(worktreeId, tab.executionHostId)
  }
  if (tab.contentType === 'agent-session') {
    activateStructuredAgentSessionTab({ worktreeId, tabId: tab.id })
    return true
  }
  if (tab.contentType === 'terminal' && chatLeafId) {
    const latest = useAppStore.getState()
    latest.focusGroup(worktreeId, tab.groupId)
    latest.activateTab(tab.id, { worktreeId })
    activateTabAndFocusPane(tab.entityId, chatLeafId, { collapseExpandedPane: true })
    activateTerminalTabOnOwner(worktreeId, tab.entityId, chatLeafId)
    requestNativeChatComposerFocus(tab.entityId)
    return true
  }
  const latest = useAppStore.getState()
  latest.focusGroup(worktreeId, tab.groupId)
  latest.activateTab(tab.id, { worktreeId })
  latest.setActiveTabType('agent-session', worktreeId)
  nativeChatComposerScopeDestination(target.scopeKey)?.focus({ caretAtEnd: true, glow: true })
  return true
}
