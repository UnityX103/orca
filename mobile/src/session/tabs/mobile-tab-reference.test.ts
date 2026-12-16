import { describe, expect, it } from 'vitest'
import {
  chatSessionForTabId,
  findTerminalsForTabId,
  normalizeBrowserPageReference
} from '../../../../src/cli/tab-reference/copied-tab-reference-parse'
import { formatMobileTabReference } from './mobile-tab-reference'

describe('formatMobileTabReference', () => {
  it('formats terminal, chat, browser, and editor tabs identically to desktop Copy Tab ID', () => {
    const terminalBlock = formatMobileTabReference({
      type: 'terminal',
      id: '11111111-1111-4111-8111-111111111111:pane-2',
      parentTabId: '11111111-1111-4111-8111-111111111111',
      leafId: 'pane-2',
      title: 'zsh',
      terminal: 'term_1',
      isActive: true
    })
    expect(terminalBlock).toBe('orcaTabId: 11111111-1111-4111-8111-111111111111\ntabKind: terminal')
    expect(
      findTerminalsForTabId(
        {
          snapshots: [
            {
              worktree: 'wt-1',
              tabs: [
                {
                  type: 'terminal',
                  id: '11111111-1111-4111-8111-111111111111:pane-2',
                  parentTabId: '11111111-1111-4111-8111-111111111111',
                  leafId: 'pane-2',
                  terminal: 'term_1'
                }
              ]
            }
          ]
        },
        '11111111-1111-4111-8111-111111111111'
      )
    ).toEqual([{ leafId: 'pane-2', handle: 'term_1' }])

    const chatBlock = formatMobileTabReference({
      type: 'agent-session',
      id: '22222222-2222-4222-8222-222222222222',
      sessionId: 'sess-abc',
      agent: 'codex',
      title: 'Chat',
      isActive: true
    })
    expect(chatBlock).toBe(
      'orcaTabId: 22222222-2222-4222-8222-222222222222\ntabKind: chat\norcaSessionId: sess-abc'
    )
    expect(chatSessionForTabId(chatBlock)).toBe('sess-abc')

    const browserBlock = formatMobileTabReference({
      type: 'browser',
      id: '33333333-3333-4333-8333-333333333333',
      browserWorkspaceId: 'bw-1',
      browserPageId: 'page-9',
      title: 'Docs',
      url: 'https://example.com',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      isActive: true
    })
    expect(browserBlock).toBe(
      'orcaTabId: 33333333-3333-4333-8333-333333333333\ntabKind: browser\nbrowserPageId: page-9'
    )
    expect(normalizeBrowserPageReference(browserBlock)).toBe('page-9')

    const fileBlock = formatMobileTabReference({
      type: 'file',
      id: '44444444-4444-4444-8444-444444444444',
      title: 'a.ts',
      filePath: '/repo/src/a.ts',
      relativePath: 'src/a.ts',
      mode: 'edit',
      oldPath: undefined,
      isDirty: false,
      isActive: true
    })
    expect(fileBlock).toBe(
      'orcaTabId: 44444444-4444-4444-8444-444444444444\ntabKind: editor\nfilePath: /repo/src/a.ts'
    )
  })
})
