import { describe, expect, it } from 'vitest'
import {
  parseTabReferenceHref,
  splitTabReferences,
  tabReferenceHref,
  tabReferenceToken
} from './native-chat-tab-reference'

describe('native-chat tab reference codec', () => {
  it('round-trips UUID, chat session, and file-path tab IDs with special characters', () => {
    const cases = [
      { tabId: '550e8400-e29b-41d4-a716-446655440000', label: 'Browser Tab' },
      { tabId: 'structured-agent-session-abc123', label: 'Fix [bug] \\ demo\nline' },
      { tabId: '/Users/dev/my project (1)/index.ts', label: 'index.ts' }
    ]

    for (const ref of cases) {
      const token = tabReferenceToken(ref)
      expect(parseTabReferenceHref(tabReferenceHref(ref.tabId))).toBe(ref.tabId)
      const parts = splitTabReferences(`Check ${token} please`)
      expect(parts).toEqual([
        'Check ',
        { tabId: ref.tabId, label: ref.label.replace(/\n/g, ' ') },
        ' please'
      ])
    }
  })

  it('keeps ordinary markdown links intact while splitting multiple tab references', () => {
    const first = tabReferenceToken({ tabId: 'tab-1', label: 'First' })
    const second = tabReferenceToken({ tabId: 'tab-2', label: 'Second' })
    const input = `Compare [docs](https://example.com) with ${first} and ${second}.`
    expect(splitTabReferences(input)).toEqual([
      'Compare [docs](https://example.com) with ',
      { tabId: 'tab-1', label: 'First' },
      ' and ',
      { tabId: 'tab-2', label: 'Second' },
      '.'
    ])
  })
})
