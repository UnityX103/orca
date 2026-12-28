import {
  toVisibleTabType,
  type Tab
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { useAppStore } from '@/store/index'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import {
  workspaceOwnerKeys,
  type WorktreeRuntimeOwnerState
} from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import {
  activateBrowserTabOnOwner,
  activateTerminalTabOnOwner
} from '@/lib/workspace/tabs/terminal-tab-owner-activation'
import { readStructuredChatTabName } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { getEditorDisplayLabel } from '@/store/slices/editor/presentation/editor-labels'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { getBrowserTabLabel } from '../../tab-bar/browser-tabs/browser-tab-label'

export function findWorkspaceTabById(
  state: Pick<AppState, 'activeWorktreeId' | 'unifiedTabsByWorktree'>,
  tabId: string
): Tab | null {
  if (!tabId) {
    return null
  }
  const activeWorktreeId = state.activeWorktreeId
  if (activeWorktreeId) {
    const activeMatch = (state.unifiedTabsByWorktree[activeWorktreeId] ?? []).find(
      (tab) => tab.id === tabId
    )
    if (activeMatch) {
      return activeMatch
    }
  }
  for (const [worktreeId, tabs] of ownWorkspaceEntries(state.unifiedTabsByWorktree)) {
    if (worktreeId === activeWorktreeId) {
      continue
    }
    const found = tabs.find((tab) => tab.id === tabId)
    if (found) {
      return found
    }
  }
  return null
}

type WorkspaceTabDisplayNameState = WorktreeRuntimeOwnerState &
  Pick<
    AppState,
    | 'activeWorktreeId'
    | 'unifiedTabsByWorktree'
    | 'tabsByWorktree'
    | 'browserTabsByWorktree'
    | 'openFiles'
    | 'settings'
  >

export function resolveWorkspaceTabDisplayName(
  state: WorkspaceTabDisplayNameState,
  tabId: string
): string | null {
  const tab = findWorkspaceTabById(state, tabId)
  if (!tab) {
    return null
  }
  if (tab.contentType === 'terminal') {
    const terminalTab = (state.tabsByWorktree[tab.worktreeId] ?? []).find(
      (candidate) => candidate.id === tab.entityId
    )
    const generatedEnabled = state.settings?.tabAutoGenerateTitle === true
    return (
      terminalTab?.customTitle?.trim() ||
      (generatedEnabled ? terminalTab?.generatedTitle?.trim() : '') ||
      terminalTab?.title?.trim() ||
      tab.customLabel?.trim() ||
      tab.label
    )
  }
  if (tab.contentType === 'browser') {
    const browserTab = (state.browserTabsByWorktree[tab.worktreeId] ?? []).find(
      (candidate) => candidate.id === tab.entityId
    )
    if (browserTab) {
      return getBrowserTabLabel(browserTab)
    }
    return tab.customLabel?.trim() || tab.label
  }
  if (tab.contentType === 'agent-session') {
    return readStructuredChatTabName(tab, state)
  }
  if (
    tab.contentType === 'editor' ||
    tab.contentType === 'diff' ||
    tab.contentType === 'conflict-review' ||
    tab.contentType === 'check-details' ||
    tab.contentType === 'git-graph'
  ) {
    const file = state.openFiles.find((candidate) => candidate.id === tab.entityId)
    return tab.customLabel?.trim() || (file ? getEditorDisplayLabel(file) : '') || tab.label
  }
  return tab.customLabel?.trim() || tab.label
}

export function useWorkspaceTabDisplayName(tabId: string, fallbackLabel: string): string {
  const liveName = useAppStoreFields(
    [
      ...workspaceOwnerKeys,
      'unifiedTabsByWorktree',
      'tabsByWorktree',
      'browserTabsByWorktree',
      'openFiles'
    ],
    (state) => resolveWorkspaceTabDisplayName(state, tabId)
  )
  return liveName || fallbackLabel || tabId
}

export function activateWorkspaceTabById(tabId: string): boolean {
  const state = useAppStore.getState()
  const tab = findWorkspaceTabById(state, tabId)
  if (!tab) {
    return false
  }
  if (state.activeWorktreeId !== tab.worktreeId) {
    state.setActiveWorktree(tab.worktreeId, tab.executionHostId)
  }
  if (tab.contentType === 'agent-session') {
    return activateStructuredAgentSessionTab({
      worktreeId: tab.worktreeId,
      tabId: tab.id,
      flashPane: true
    })
  }
  const latest = useAppStore.getState()
  latest.focusGroup(tab.worktreeId, tab.groupId)
  latest.activateTab(tab.id, { worktreeId: tab.worktreeId })
  latest.setActiveTabType(toVisibleTabType(tab.contentType), tab.worktreeId)
  if (tab.contentType === 'terminal') {
    activateTerminalTabOnOwner(tab.worktreeId, tab.entityId, null)
  } else if (tab.contentType === 'browser') {
    activateBrowserTabOnOwner(tab.worktreeId, tab.id, tab.entityId)
  }
  return true
}
