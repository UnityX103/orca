import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../../shared/bots/items/bot-items'
import { BotItemBody } from './BotItemView'

const workingSince = Date.now() - 20 * 60_000
const asker = { kind: 'bot' as const, botId: fixtureCos.id, chatId: 'chat-home' }
const item = makeTestBotItem(412, {
  title: 'Trim the release checklist',
  owner: { botId: fixtureCos.id, name: 'Release helper' },
  status: 'working',
  createdAt: workingSince,
  doneMeans: 'The checklist has one line per step and CI is green.',
  links: [
    {
      kind: 'dispatch',
      ref: 'ctx_release_checklist',
      latest: null,
      title: 'Trim the release checklist',
      state: 'working',
      agent: 'claude',
      host: null,
      startedAt: workingSince + 60_000,
      settledAt: null,
      report: null,
      pr: null
    }
  ]
})
const events: BotItemEvent[] = [
  { id: 'e70', kind: 'made', actor: asker, data: {}, at: workingSince },
  {
    id: 'e71',
    kind: 'status',
    actor: asker,
    data: { from: 'planned', to: 'working' },
    at: workingSince + 30_000
  }
]

// A live worker and no comments yet: the Activity rows tell the story, with no empty-state line.
export const workingNoComments = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-[520px] flex-col bg-sidebar">
      <BotItemBody
        bot={{ ...fixtureCos, name: 'Release helper' }}
        item={item}
        view={{
          item,
          events,
          eventsRead: true,
          refreshed: true,
          hasEarlier: false,
          failed: false,
          deleted: false,
          loadEarlier: () => {},
          retry: () => {}
        }}
      />
    </div>
  )
})

// A timeline with nothing on it yet keeps the line, on the Activity label's edge.
export const emptyTimeline = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-[360px] flex-col bg-sidebar">
      <BotItemBody
        bot={{ ...fixtureCos, name: 'Release helper' }}
        item={{ ...item, links: [] }}
        view={{
          item: { ...item, links: [] },
          events: [],
          eventsRead: true,
          refreshed: true,
          hasEarlier: false,
          failed: false,
          deleted: false,
          loadEarlier: () => {},
          retry: () => {}
        }}
      />
    </div>
  )
})

const remoteRunningItem = makeTestBotItem(145, {
  title: 'Realtime face search refresh without stagger',
  owner: { botId: fixtureCos.id, name: 'Game bot' },
  status: 'working',
  createdAt: workingSince,
  links: [
    {
      kind: 'dispatch',
      ref: 'ctx_remote_1',
      latest: 'ctx_remote_2',
      title: 'Realtime face search refresh without stagger',
      state: 'working',
      agent: 'antigravity',
      host: '100.114.255.16',
      hostEnvironmentId: 'env_win',
      startedAt: workingSince + 60_000,
      settledAt: null,
      report: null,
      pr: null
    },
    {
      kind: 'url',
      ref: 'https://example.invalid/pulls/226'
    }
  ]
})

const stuckEndedItem = makeTestBotItem(147, {
  title: 'Enable eye tracking when minimized to animal avatar',
  owner: { botId: fixtureCos.id, name: 'Game bot' },
  status: 'working',
  createdAt: workingSince,
  links: [
    {
      kind: 'dispatch',
      ref: 'ctx_remote_ended',
      latest: null,
      title: 'Enable eye tracking when minimized to animal avatar',
      state: 'completed',
      agent: 'antigravity',
      host: '100.114.255.16',
      hostEnvironmentId: 'env_win',
      startedAt: workingSince + 60_000,
      settledAt: workingSince + 12 * 60_000,
      report: { subject: 'PR #225 updated with v2 MP4', body: null },
      pr: null
    },
    {
      kind: 'url',
      ref: 'https://example.invalid/pulls/225'
    }
  ]
})

const idleWorkerItem = makeTestBotItem(150, {
  title: 'Rebase c6-wwise-fix and verify loop trigger',
  owner: { botId: fixtureCos.id, name: 'Audio bot' },
  status: 'working',
  createdAt: workingSince,
  links: [
    {
      kind: 'dispatch',
      ref: 'ctx_idle_worker',
      latest: null,
      title: 'Update Wwise hint prefix and verify soundbank',
      state: 'working',
      idle: true,
      agent: 'codex',
      host: null,
      startedAt: workingSince + 60_000,
      settledAt: null,
      report: null,
      pr: null
    }
  ]
})

export const executionStates = defineFixture({
  width: 1120,
  render: () => (
    <div className="grid grid-cols-3 gap-4 bg-background p-4">
      {[remoteRunningItem, idleWorkerItem, stuckEndedItem].map((entry) => (
        <div
          key={entry.uid}
          className="flex h-[320px] flex-col overflow-hidden rounded-md border border-border bg-sidebar"
        >
          <BotItemBody
            bot={{ ...fixtureCos, name: entry.owner.name ?? 'Bot' }}
            item={entry}
            view={{
              item: entry,
              events,
              eventsRead: true,
              refreshed: true,
              hasEarlier: false,
              failed: false,
              deleted: false,
              loadEarlier: () => {},
              retry: () => {}
            }}
          />
        </div>
      ))}
    </div>
  )
})
