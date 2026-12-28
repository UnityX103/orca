import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActionSheetAction } from '../components/sheets/ActionSheetModal'
import type { FileSharer } from '../platform/file-sharing/file-sharer-contract'
import type { MobileSessionController } from './use-mobile-session-controller'

const mocks = vi.hoisted(() => {
  const state: {
    sharer: FileSharer | null
    lastGroups: ActionSheetAction[][]
  } = {
    sharer: null,
    lastGroups: []
  }
  return state
})

vi.mock('react-native', () => ({
  StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 },
  View: 'View',
  Text: 'Text'
}))

vi.mock('lucide-react-native', () => ({
  Columns2: () => null,
  Copy: () => null,
  FileText: () => null,
  Pencil: () => null,
  RefreshCw: () => null,
  RotateCw: () => null,
  Share: () => null,
  SquareChevronRight: () => null
}))

vi.mock('../platform/file-sharing/file-sharer', () => ({
  useFileSharer: () => mocks.sharer
}))

vi.mock('../platform/haptics/haptics', () => ({
  triggerError: vi.fn()
}))

vi.mock('../host-update-notice/HostUpdateNotice', () => ({
  useHostUpdateToast: () => ({ message: () => {} })
}))

vi.mock('../agent-history/MobileAgentSessionHistoryIcon', () => ({
  MobileAgentSessionHistoryIcon: () => null
}))

vi.mock('../browser/tab-navigation/use-mobile-browser-profiles', () => ({
  useMobileBrowserProfiles: () => []
}))

vi.mock('../navigation/workspace-execution-host', () => ({
  useWorkspaceOnPairedHost: () => true
}))

vi.mock('../worktree/execution-hosts/use-route-capability', () => ({
  useRouteCapability: () => false
}))

vi.mock('./tabs/mobile-worker-auto-close', () => ({
  useMobileAllowAutoCloseActions: () => [],
  useMobileWorkerKeepOpenActions: () => [],
  workerSubjectOf: () => null
}))

vi.mock('../components/nav-bar/PullDownMenu', () => ({
  PullDownMenu: ({ groups }: { groups: ActionSheetAction[][] | (() => ActionSheetAction[][]) }) => {
    mocks.lastGroups = typeof groups === 'function' ? groups() : groups
    return null
  }
}))

import { mobileSessionHeaderMenuScopeKey } from './mobile-header-menu-target'
import { MobileSessionHeaderMoreMenu } from './MobileSessionHeaderMoreMenu'

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)

function makeController(
  tab: MobileSessionController['tabState']['sessionTabs'][number]
): MobileSessionController {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test stub supplies only the controller fields MobileSessionHeaderMoreMenu reads for file/markdown tabs.
  return {
    route: {
      hostId: 'host-1',
      worktreeId: 'wt-mida',
      isFolderWorkspaceRoute: false,
      isFloatingWorkspaceRoute: false
    },
    sheets: {
      headerMoreActionsTarget: {
        scopeKey: mobileSessionHeaderMenuScopeKey('host-1', 'wt-mida'),
        tabId: tab.id
      },
      setHeaderMoreActionsTarget: vi.fn(),
      setShowTerminalLayout: vi.fn(),
      setRenameTarget: vi.fn()
    },
    panelRoutes: {
      showAgentSessionHistoryAction: false,
      openAgentSessionHistory: vi.fn(),
      createTabBusy: false,
      handleOpenQuickCommands: vi.fn()
    },
    terminalWebview: { canSplitTerminals: false, terminalSplitActive: false },
    selection: { activeSessionTab: tab },
    tabState: { activeSessionTabId: tab.id, sessionTabs: [tab], activeHandle: null },
    connection: { connState: 'connected', client: null, hostCapabilities: null },
    nativeChat: {
      nativeChatController: { isTabChatView: () => false },
      nativeChatTranscriptIsLocalReadable: () => false,
      toggleTabChatView: vi.fn()
    },
    terminalState: { terminalModes: new Map() },
    streamDisplay: { toggleDisplayMode: vi.fn() },
    terminalCreate: { handleCreateTerminal: vi.fn() },
    terminalInput: { handleClearTerminal: vi.fn() },
    documents: { markdownDocs: new Map() },
    markdownActions: { copyMarkdownText: vi.fn(), discardMarkdownLocalContent: vi.fn() },
    documentReaders: { readFileTab: vi.fn() },
    hostFeatures: { browserHostSupport: { hardReload: false } },
    contentCreate: { handleBrowserHardReload: vi.fn() },
    bulkClose: { closeWithBulkActions: () => [] },
    bot: { routeBot: null },
    feedback: { showToast: vi.fn() }
  } as unknown as MobileSessionController
}

describe('MobileSessionHeaderMoreMenu file sharing', () => {
  let renderer: ReactTestRenderer | null = null

  beforeEach(() => {
    mocks.sharer = null
    mocks.lastGroups = []
  })

  afterEach(() => {
    if (renderer) {
      act(() => {
        renderer?.unmount()
      })
      renderer = null
    }
  })

  it('exposes Share for file and markdown tabs using relativePath and omits it on shells without file sharing', async () => {
    const share = vi.fn(async () => {})
    mocks.sharer = { share, cancel: vi.fn() }

    const fileTab = {
      type: 'file' as const,
      id: 'tab-video',
      title: 'ztt_sms_acceptance.mp4',
      filePath: '/Users/xpy/repos/mida2025/TestTemp/ztt_sms_acceptance.mp4',
      relativePath: 'TestTemp/ztt_sms_acceptance.mp4',
      mode: 'edit' as const,
      oldPath: undefined,
      isDirty: false,
      isActive: true
    }

    act(() => {
      renderer = create(
        <MobileSessionHeaderMoreMenu
          controller={makeController(fileTab)}
          anchorRef={{ current: null }}
        />
      )
    })

    const shareAction = mocks.lastGroups[0]?.find((action) => action.id === 'share')
    expect(shareAction).toMatchObject({
      id: 'share',
      label: 'Share',
      disabled: false,
      closeBeforePress: true
    })

    await act(async () => {
      shareAction?.onPress()
      await Promise.resolve()
    })
    expect(share).toHaveBeenCalledWith({
      worktreeId: 'wt-mida',
      relativePath: 'TestTemp/ztt_sms_acceptance.mp4'
    })

    const markdownTab = {
      type: 'markdown' as const,
      id: 'tab-md',
      title: 'README.md',
      filePath: '/Users/xpy/repos/mida2025/README.md',
      relativePath: 'README.md',
      isDirty: false,
      isActive: true,
      documentVersion: '1'
    }
    act(() => {
      renderer?.update(
        <MobileSessionHeaderMoreMenu
          controller={makeController(markdownTab)}
          anchorRef={{ current: null }}
        />
      )
    })
    expect(mocks.lastGroups[0]?.find((action) => action.id === 'share')).toMatchObject({
      id: 'share',
      closeBeforePress: true
    })

    mocks.sharer = null
    act(() => {
      renderer?.update(
        <MobileSessionHeaderMoreMenu
          controller={makeController(fileTab)}
          anchorRef={{ current: null }}
        />
      )
    })
    expect(mocks.lastGroups[0]?.find((action) => action.id === 'share')).toBeUndefined()
  })

  it('exposes Copy Tab ID for open tabs and copies the formatted desktop tab reference', async () => {
    const chatTab = {
      type: 'agent-session' as const,
      id: 'tab-chat-1',
      sessionId: 'sess-123',
      agent: 'codex' as const,
      title: 'Codex',
      isActive: true
    }
    const controller = makeController(chatTab)

    act(() => {
      renderer = create(
        <MobileSessionHeaderMoreMenu controller={controller} anchorRef={{ current: null }} />
      )
    })

    const copyAction = mocks.lastGroups[0]?.find((action) => action.id === 'copyTabId')
    expect(copyAction).toMatchObject({ id: 'copyTabId', label: 'Copy Tab ID' })

    await act(async () => {
      copyAction?.onPress()
      await Promise.resolve()
    })
    expect(controller.markdownActions.copyMarkdownText).toHaveBeenCalledWith(
      'orcaTabId: tab-chat-1\ntabKind: chat\norcaSessionId: sess-123',
      'Tab ID copied',
      'Could not copy tab ID'
    )
  })
})
