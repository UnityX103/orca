import { describe, expect, it } from 'vitest'
import { makeTestBotItem } from './items/bot-item.test-fixture'
import type { BotItemLinkView } from './items/bot-items'
import {
  botItemExecution,
  botItemPromotedExecutionKeys,
  botItemRowExecutionKey
} from './bot-item-execution'

function workerLink(
  ref: string,
  overrides: Partial<Extract<BotItemLinkView, { kind: 'dispatch' }>> = {}
): Extract<BotItemLinkView, { kind: 'dispatch' }> {
  return {
    kind: 'dispatch',
    ref,
    latest: null,
    title: `Worker ${ref}`,
    state: 'working',
    host: null,
    startedAt: 1_000,
    settledAt: null,
    report: null,
    pr: null,
    ...overrides
  }
}

describe('botItemExecution', () => {
  it('ranks active running workers ahead of idle and unreachable ones, deduplicating chains', () => {
    const item = makeTestBotItem(145, {
      status: 'working',
      links: [
        workerLink('ctx_unknown', { state: 'unknown', startedAt: 5_000 }),
        workerLink('ctx_idle', { state: 'working', idle: true, startedAt: 4_000 }),
        workerLink('ctx_initial', { latest: 'ctx_run', state: 'working', startedAt: 3_000 }),
        workerLink('ctx_run', { state: 'working', startedAt: 3_000 })
      ]
    })
    const summary = botItemExecution(item)
    expect(summary?.kind).toBe('live')
    if (summary?.kind !== 'live') {
      return
    }
    expect(summary.entries.map((entry) => [entry.link.ref, entry.phase])).toEqual([
      ['ctx_initial', 'running'],
      ['ctx_idle', 'idle'],
      ['ctx_unknown', 'unreachable']
    ])
    // Only the top two live sessions are promoted into the header; the third stays in Links.
    expect([...botItemPromotedExecutionKeys(summary)]).toEqual([
      'dispatch:ctx_initial',
      'dispatch:ctx_idle'
    ])
  })

  it('surfaces the newest ended or stopped worker on In progress items with no live worker', () => {
    const ended = makeTestBotItem(147, {
      status: 'working',
      links: [
        workerLink('ctx_old', { state: 'completed', startedAt: 1_000, settledAt: 2_000 }),
        workerLink('ctx_new', { state: 'completed', startedAt: 3_000, settledAt: 4_000 }),
        workerLink('ctx_missing', { state: 'missing', startedAt: null, settledAt: null })
      ]
    })
    expect(botItemExecution(ended)).toMatchObject({
      kind: 'inactive',
      phase: 'ended',
      latest: { phase: 'ended', key: 'dispatch:ctx_new' }
    })

    const stopped = makeTestBotItem(148, {
      status: 'working',
      links: [workerLink('ctx_fail', { state: 'failed', settledAt: 5_000 })]
    })
    expect(botItemExecution(stopped)).toMatchObject({
      kind: 'inactive',
      phase: 'stopped',
      latest: { phase: 'stopped', key: 'dispatch:ctx_fail' }
    })

    const none = makeTestBotItem(149, { status: 'working', links: [] })
    expect(botItemExecution(none)).toEqual({ kind: 'inactive', phase: 'none', latest: null })
  })

  it('returns null on non-working items without live workers and updates row key on state transitions', () => {
    const planned = makeTestBotItem(10, {
      status: 'planned',
      links: [workerLink('ctx_done', { state: 'completed', settledAt: 2_000 })]
    })
    expect(botItemExecution(planned)).toBeNull()
    expect(botItemRowExecutionKey(planned)).toBeNull()

    const needsYouWithLive = makeTestBotItem(11, {
      status: 'needs_you',
      links: [workerLink('ctx_live', { state: 'working' })]
    })
    expect(botItemExecution(needsYouWithLive)?.kind).toBe('live')

    const running = makeTestBotItem(12, {
      status: 'working',
      links: [workerLink('ctx_1', { state: 'working' })]
    })
    const idle = makeTestBotItem(12, {
      status: 'working',
      links: [workerLink('ctx_1', { state: 'working', idle: true })]
    })
    expect(botItemRowExecutionKey(running)).not.toBe(botItemRowExecutionKey(idle))
    expect(botItemRowExecutionKey(running, { snoozed: true })).toBeNull()
  })
})
