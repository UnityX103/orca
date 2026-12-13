import {
  formatTabReference,
  type TabReference
} from '../../../../src/shared/workspace-layout/tab-groups/tab-reference'
import type { MobileSessionTab } from './mobile-session-tabs'

export function mobileTabReference(tab: MobileSessionTab): TabReference {
  switch (tab.type) {
    case 'terminal': {
      const unifiedTabId = tab.parentTabId || tab.id
      return {
        unifiedTabId,
        kind: 'terminal',
        terminalTabId: tab.parentTabId || null
      }
    }
    case 'agent-session':
      return {
        unifiedTabId: tab.id,
        kind: 'chat',
        orcaSessionId: tab.sessionId
      }
    case 'browser':
      return {
        unifiedTabId: tab.id,
        kind: 'browser',
        browserPageId: tab.browserPageId ?? null
      }
    case 'markdown':
    case 'file':
      return {
        unifiedTabId: tab.id,
        kind: 'editor',
        filePath: tab.filePath || tab.relativePath || null
      }
  }
}

export function formatMobileTabReference(tab: MobileSessionTab): string {
  return formatTabReference(mobileTabReference(tab))
}
