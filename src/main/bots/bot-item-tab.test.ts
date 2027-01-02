import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_NOW } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import {
  checkedWorkerOrigin,
  routeWorkerStartToDedicatedTab
} from '../runtime/rpc/methods/bots/items/worker-origin'
import { BOT_ITEMS_WRITE_METHODS } from '../runtime/rpc/methods/bots/items/write-methods'
import { closeFinishedBotChat, closeFinishedBotChatIfIdle } from './chats/bot-finished-chat-close'
import { closeFinishedDedicatedItemTabs } from './bot-item-tab-sweep'
import {
  asRuntime,
  asStub,
  asyncItemsRemote,
  attachChat,
  botLoc,
  HOME,
  HOME_FOLDER_ID,
  makeAuto,
  makeBot,
  NO_TASK_CHAT,
  TASK_CHAT,
  testChatId
} from './chats/bot-finished-chat-close.test-fixture'
import {
  clearStructuredSessionUnsentDraftsForSender,
  formatBotItemTabTitle,
  hasStructuredSessionUnsentDraft,
  maybeRenameDedicatedBotItemTab,
  resetStructuredSessionUnsentDraftsForTests,
  setStructuredSessionUnsentDraft,
  shouldCreateDedicatedItemTab
} from './bot-item-tab'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { BotItemWriteRevisions } from './items/bot-item-write-revisions'
import { BotItemsStore } from './items/bot-items-store'

const DEDICATED_A = testChatId(31)
const DEDICATED_B = testChatId(32)
const DEDICATED_C = testChatId(33)

describe('dedicated bot item tabs', () => {
  let rig: QueuedMessageTestRig | undefined
  let db: OrchestrationDb | undefined
  let itemsStore: BotItemsStore | undefined
  let tmpDir: string | undefined

  afterEach(async () => {
    resetStructuredSessionUnsentDraftsForTests()
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    db?.close()
    itemsStore?.dispose()
    void (tmpDir && rmSync(tmpDir, { recursive: true, force: true }))
    rig = db = itemsStore = tmpDir = undefined
  })

  async function setup(primary: OrcaSessionId = DEDICATED_A) {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-item-tab-'))
    const d = (db = new OrchestrationDb(join(tmpDir, 'orchestration.db')))
    const store = (itemsStore = BotItemsStore.open(join(tmpDir, 'bot-items.sqlite')))
    let runtimeRef: ReturnType<typeof asRuntime> | null = null
    let hostRef: QueuedMessageTestRig['host'] | null = null
    const r = (rig = await createQueuedMessageTestRig({
      sessionId: primary,
      location: botLoc(),
      hostDeps: {
        conversationNaming: asStub({
          publishName: () => {},
          activeSessionIds: () => [],
          failure: () => undefined,
          failureOutput: () => null,
          regenerate: () => false,
          setUserName: (
            id: string,
            name: string,
            write: 'rename' | 'release',
            expectation?: { expectedName?: string | null }
          ) =>
            hostRef?.deps.store.setUserConversationName(id, name, write, expectation) ??
            Promise.resolve(null),
          setProviderName: async () => false
        }),
        onSubscribersEmpty: (sessionId) => {
          if (runtimeRef) {
            void closeFinishedBotChatIfIdle(runtimeRef, sessionId)
          }
        }
      }
    }))
    hostRef = r.host
    setStructuredAgentSessionHost(r.host)
    await eventually(() =>
      expect(r.host.collaboratorsForTests().sessions.get(primary)?.child?.phase).toBe('ready')
    )
    await r.host.tabs.setSessionTabVisibility(primary, true)
    expect(await attachChat(r.host, HOME, 'thread-home')).toMatchObject({ ok: true })
    await r.host.tabs.setSessionTabVisibility(HOME, true)
    const bot = makeBot(HOME)
    const automations: Automation[] = []
    const itemWrites = new BotItemWriteRevisions()
    const closeChatTabs = vi.fn(async () => ({ hostList: true }))
    const updateAutomation = vi.fn(async (id: string, updates: { bot?: Automation['bot'] }) => {
      const target = automations.find((entry) => entry.id === id)
      if (target && updates.bot) {
        target.bot = updates.bot
      }
      return target
    })
    const runtime = asRuntime({
      parts: {
        chatHost: { ensureStructuredAgentSessionHost: async () => {} },
        host: {
          requireStore: () => ({
            getFolderWorkspaces: () => [{ id: HOME_FOLDER_ID, folderPath: '/tmp/bots/finish-bot' }],
            getBots: () => [bot],
            getBotsIncludingPending: () => [bot]
          })
        },
        chats: {
          chatTabPeople: () => ['owner'],
          chatTabPersonOf: () => 'owner' as const,
          teammateChatTabSessionIds: () => new Set<string>(),
          captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
          currentLocalStructuredSessionPresentation: () => null,
          retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
          removeCapturedStructuredSessionSavedTabs: vi.fn(),
          publishStructuredAgentSessionTab: async ({ sessionId: sid }: { sessionId: string }) => {
            await r.host.tabs.setSessionTabVisibility(sid, true)
          }
        },
        tabClose: { closeChatTabs },
        orchestration: {
          getExistingOrchestrationDb: () => d,
          getOrchestrationDb: () => d
        },
        commands: {
          automations: {
            list: () => automations,
            show: (id: string) => {
              const found = automations.find((entry) => entry.id === id)
              if (!found) {
                throw new Error(`missing automation ${id}`)
              }
              return found
            },
            update: updateAutomation
          }
        },
        bots: {
          records: {
            list: () => [bot],
            enabled: () => true,
            assertEnabled: () => {},
            workChoices: () => BOT_WORK_CHOICE_DEFAULTS
          },
          lookAround: {
            botOfLook: () => null,
            botOfTidyUp: () => null,
            get: () => ({ runs: [], suggestions: [], dismissals: [], tidyUp: { runs: [] } })
          },
          botItems: {
            itemWrites,
            store: () => ({
              ...asyncItemsRemote(store),
              byNumber: async (n: number) => store.byNumber(n),
              get: async (uid: string) => store.get(uid),
              links: async (uid: string) => store.links(uid),
              link: async (...args: Parameters<BotItemsStore['link']>) => store.link(...args),
              events: async (...args: Parameters<BotItemsStore['events']>) => store.events(...args)
            }),
            existingStore: async () => asyncItemsRemote(store),
            chatRootOf: (id: string) => id,
            chatSource: () => ({ kind: 'home' as const, title: 'Home Chat' }),
            owningChat: ({ chatId }: { chatId: string }) => ({
              id: chatId,
              kind: 'chat',
              title: null
            }),
            changed: vi.fn(),
            sendOwedMail: async () => {},
            numbers: { saw: vi.fn() },
            views: async (records: ReturnType<BotItemsStore['get']>[]) =>
              records.map((record) => ({
                ...record,
                links: record ? store.links(record.uid) : []
              }))
          }
        }
      }
    })
    runtimeRef = runtime
    return { rig: r, db: d, store, bot, runtime, automations, closeChatTabs, updateAutomation }
  }

  it('scopes dedicated tabs to single-bot Home Chat items and formats titles cleanly', () => {
    const rt = asRuntime({
      parts: {
        chatHost: { ensureStructuredAgentSessionHost: async () => {} },
        host: { requireStore: () => ({}) }
      }
    })
    expect(
      shouldCreateDedicatedItemTab({
        runtime: rt,
        sameBot: true,
        explicitChat: undefined,
        sourceKind: 'home',
        sessionId: HOME,
        hasSlackOrigin: false
      })
    ).toBe(true)
    expect(
      shouldCreateDedicatedItemTab({
        runtime: rt,
        sameBot: true,
        explicitChat: undefined,
        sourceKind: 'home',
        sessionId: 'bot-group-member-room-1-bot-1',
        hasSlackOrigin: false
      })
    ).toBe(false)
    expect(
      shouldCreateDedicatedItemTab({
        runtime: rt,
        sameBot: true,
        explicitChat: 'new',
        sourceKind: 'home',
        sessionId: HOME,
        hasSlackOrigin: false
      })
    ).toBe(false)
    expect(
      shouldCreateDedicatedItemTab({
        runtime: rt,
        sameBot: true,
        explicitChat: undefined,
        sourceKind: 'home',
        sessionId: HOME,
        hasSlackOrigin: true
      })
    ).toBe(false)
    expect(
      shouldCreateDedicatedItemTab({
        runtime: rt,
        sameBot: true,
        explicitChat: undefined,
        sourceKind: 'chat',
        sessionId: DEDICATED_A,
        hasSlackOrigin: false
      })
    ).toBe(false)
    expect(
      shouldCreateDedicatedItemTab({
        runtime: rt,
        sameBot: false,
        explicitChat: undefined,
        sourceKind: 'home',
        sessionId: HOME,
        hasSlackOrigin: false
      })
    ).toBe(false)

    expect(formatBotItemTabTitle(12, '  Fix   mobile   video upload ')).toBe(
      '#12 Fix mobile video upload'
    )
    const clipped = formatBotItemTabTitle(7, 'A'.repeat(100))
    expect(clipped.length).toBeLessThanOrEqual(64)
    expect(clipped.endsWith('…')).toBe(true)
  })

  it('silently auto-recycles closed dedicated item tabs while keeping regular side-chat tabs open', async () => {
    const { rig: r, db: d, store, bot, runtime, closeChatTabs } = await setup(DEDICATED_A)
    expect(await attachChat(r.host, TASK_CHAT, 'thread-regular')).toMatchObject({ ok: true })
    await r.host.tabs.setSessionTabVisibility(TASK_CHAT, true)
    const reader = readAgentSessionRecordStore()!

    const regularActor = { kind: 'bot' as const, botId: bot.id, chatId: TASK_CHAT }
    const regularItem = store.add(
      {
        ownerBotId: bot.id,
        chatId: TASK_CHAT,
        status: 'working',
        source: { kind: 'chat', title: 'Regular side chat' },
        title: 'Regular side chat',
        links: []
      },
      regularActor
    )
    store.close(regularItem.uid, 'done', 'Done', regularActor, undefined, HOST_TEST_NOW)

    const homeActor = { kind: 'bot' as const, botId: bot.id, chatId: HOME }
    const dedicatedItem = store.add(
      {
        ownerBotId: bot.id,
        chatId: DEDICATED_A,
        status: 'working',
        source: { kind: 'chat', title: 'Fix crash', dedicatedTab: true },
        title: 'Fix crash',
        links: []
      },
      homeActor
    )
    expect(store.get(dedicatedItem.uid)?.source.dedicatedTab).toBe(true)
    expect(store.chatsHoldingItems(bot.id, [TASK_CHAT, DEDICATED_A]).dedicatedTabChats).toEqual([
      DEDICATED_A
    ])
    store.close(dedicatedItem.uid, 'done', 'Fixed', homeActor, undefined, HOST_TEST_NOW)

    // Regular visible side-chat tab stays open; dedicated item tab recycles silently.
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    expect(sessionTabPlaceCheck(reader)(TASK_CHAT)).toBe('tab')

    expect(await closeFinishedBotChat(runtime, bot.id, DEDICATED_A, 'task')).toBe(true)
    expect(sessionTabPlaceCheck(reader)(DEDICATED_A)).toBe('closed')
    expect(closeChatTabs).toHaveBeenCalledWith({ people: ['owner'], sessionId: DEDICATED_A })
    // Full chat record/history remains persisted and Home Chat receives zero handover noise.
    expect(reader.getRecord(DEDICATED_A)?.sessionId).toBe(DEDICATED_A)
    expect(
      d.db
        .prepare('SELECT id FROM messages WHERE to_handle = ?')
        .all(formatOrcaSessionAddress(HOME))
    ).toEqual([])
  })

  it('defers recycling while viewed or holding an unsent draft, and recycles once clear', async () => {
    const { rig: r, store, bot, runtime } = await setup(DEDICATED_A)
    expect(await attachChat(r.host, DEDICATED_B, 'thread-draft')).toMatchObject({ ok: true })
    await r.host.tabs.setSessionTabVisibility(DEDICATED_B, true)
    const reader = readAgentSessionRecordStore()!
    const homeActor = { kind: 'bot' as const, botId: bot.id, chatId: HOME }

    const viewedItem = store.add(
      {
        ownerBotId: bot.id,
        chatId: DEDICATED_A,
        status: 'working',
        source: { kind: 'chat', title: 'Viewed item', dedicatedTab: true },
        title: 'Viewed item',
        links: []
      },
      homeActor
    )
    const unsubscribe = await r.host.subscribe({
      id: 'viewer-1',
      sessionId: DEDICATED_A,
      emit: () => {}
    })
    store.close(viewedItem.uid, 'done', 'Done', homeActor, undefined, HOST_TEST_NOW)
    expect(await closeFinishedBotChat(runtime, bot.id, DEDICATED_A, 'task')).toBe(false)
    expect(sessionTabPlaceCheck(reader)(DEDICATED_A)).toBe('tab')

    // Leaving the tab drops subscriber count to 0 and triggers onSubscribersEmpty -> auto-recycle.
    unsubscribe()
    await eventually(() => expect(sessionTabPlaceCheck(reader)(DEDICATED_A)).toBe('closed'))

    // Unsent composer draft defers recycling across direct close and idle sweep until cleared.
    const draftItem = store.add(
      {
        ownerBotId: bot.id,
        chatId: DEDICATED_B,
        status: 'working',
        source: { kind: 'chat', title: 'Draft item', dedicatedTab: true },
        title: 'Draft item',
        links: []
      },
      homeActor
    )
    store.close(draftItem.uid, 'done', 'Done', homeActor, undefined, HOST_TEST_NOW)
    expect(setStructuredSessionUnsentDraft(10, DEDICATED_B, true)).toBe(false)
    expect(setStructuredSessionUnsentDraft(20, DEDICATED_B, true)).toBe(false)
    expect(hasStructuredSessionUnsentDraft([DEDICATED_B])).toBe(true)

    expect(await closeFinishedBotChat(runtime, bot.id, DEDICATED_B, 'task')).toBe(false)
    expect(await closeFinishedDedicatedItemTabs(runtime)).toBe(0)
    expect(sessionTabPlaceCheck(reader)(DEDICATED_B)).toBe('tab')

    // Closing one window keeps the second window's draft protected.
    expect(clearStructuredSessionUnsentDraftsForSender(10)).toEqual([])
    expect(hasStructuredSessionUnsentDraft([DEDICATED_B])).toBe(true)
    expect(await closeFinishedBotChat(runtime, bot.id, DEDICATED_B, 'task')).toBe(false)

    // Clearing the final holder releases protection and recycles the tab.
    expect(setStructuredSessionUnsentDraft(20, DEDICATED_B, false)).toBe(true)
    expect(hasStructuredSessionUnsentDraft([DEDICATED_B])).toBe(false)
    expect(await closeFinishedBotChatIfIdle(runtime, DEDICATED_B)).toBe(true)
    expect(sessionTabPlaceCheck(reader)(DEDICATED_B)).toBe('closed')
  })

  it('keeps dedicated tab open while a second item or worker is active and recycles on idle sweep', async () => {
    const { rig: r, db: d, store, bot, runtime } = await setup(DEDICATED_C)
    const reader = readAgentSessionRecordStore()!
    const homeActor = { kind: 'bot' as const, botId: bot.id, chatId: HOME }
    const first = store.add(
      {
        ownerBotId: bot.id,
        chatId: DEDICATED_C,
        status: 'working',
        source: { kind: 'chat', title: 'Item 1', dedicatedTab: true },
        title: 'Item 1',
        links: []
      },
      homeActor
    )
    const second = store.add(
      {
        ownerBotId: bot.id,
        chatId: DEDICATED_C,
        status: 'working',
        source: { kind: 'chat', title: 'Item 2', dedicatedTab: true },
        title: 'Item 2',
        links: []
      },
      homeActor
    )
    const run = d.runs.createRun({
      objective: 'worker',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: DEDICATED_C
    })
    const task = d.tasks.createTask({ runId: run.id, spec: 'work' })
    d.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_worker_1',
      creator: { kind: 'system' },
      maxDepth: 5
    })

    store.close(first.uid, 'done', 'Done 1', homeActor, undefined, HOST_TEST_NOW)
    expect(await closeFinishedDedicatedItemTabs(runtime)).toBe(0)
    expect(sessionTabPlaceCheck(reader)(DEDICATED_C)).toBe('tab')

    store.close(second.uid, 'done', 'Done 2', homeActor, undefined, HOST_TEST_NOW)
    expect(await closeFinishedDedicatedItemTabs(runtime)).toBe(0)
    expect(sessionTabPlaceCheck(reader)(DEDICATED_C)).toBe('tab')

    d.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE run_id = ?").run(run.id)
    d.db.prepare("UPDATE tasks SET status = 'completed' WHERE run_id = ?").run(run.id)
    expect(await closeFinishedDedicatedItemTabs(runtime)).toBe(1)
    expect(sessionTabPlaceCheck(reader)(DEDICATED_C)).toBe('closed')
    expect(r.host.hasSession(DEDICATED_C)).toBe(false)
  })

  it('routes worker starts, linked automations, and title renames to the dedicated item tab', async () => {
    const { rig: r, store, bot, runtime, automations, updateAutomation } = await setup(DEDICATED_A)
    const reader = readAgentSessionRecordStore()!
    const homeActor = { kind: 'bot' as const, botId: bot.id, chatId: HOME }
    const added = store.add(
      {
        ownerBotId: bot.id,
        chatId: DEDICATED_A,
        status: 'working',
        source: { kind: 'chat', title: 'Old title', dedicatedTab: true },
        title: 'Old title',
        links: []
      },
      homeActor
    )
    const item = store.get(added.uid)!
    await r.host.mutations.setUserConversationName(DEDICATED_A, '#1 Old title', 'rename')

    // Worker started from Home Chat for this item routes to DEDICATED_A; starting inside DEDICATED_A needs no override.
    const homeContext = asStub<Parameters<typeof checkedWorkerOrigin>[1]>({
      orchestrationCaller: {
        address: formatOrcaSessionAddress(HOME),
        terminalHandle: null,
        paneKey: null,
        orcaSessionId: HOME,
        sessionId: HOME,
        workspaceId: botLoc().workspaceId
      },
      runtime
    })
    const checkedFromHome = await checkedWorkerOrigin('bot-item:1', homeContext)
    expect(checkedFromHome).toMatchObject({
      origin: `bot-item:${item.uid}`,
      dedicatedChat: {
        sessionId: DEDICATED_A,
        address: formatOrcaSessionAddress(DEDICATED_A)
      }
    })
    const routed = routeWorkerStartToDedicatedTab(homeContext, checkedFromHome, undefined, {
      origin: 'bot-item:1',
      from: formatOrcaSessionAddress(HOME)
    })
    expect(routed.ctx.orchestrationCaller).toMatchObject({
      sessionId: DEDICATED_A,
      orcaSessionId: DEDICATED_A,
      address: formatOrcaSessionAddress(DEDICATED_A)
    })
    expect(routed.params.from).toBe(formatOrcaSessionAddress(DEDICATED_A))
    const tabContext = asStub<Parameters<typeof checkedWorkerOrigin>[1]>({
      orchestrationCaller: {
        address: formatOrcaSessionAddress(DEDICATED_A),
        terminalHandle: null,
        paneKey: null,
        orcaSessionId: DEDICATED_A,
        sessionId: DEDICATED_A,
        workspaceId: botLoc().workspaceId
      },
      runtime
    })
    const fromTab = await checkedWorkerOrigin('bot-item:1', tabContext)
    expect(fromTab.dedicatedChat).toBeUndefined()

    // Renaming the item updates its auto-generated tab title, but preserves a manual user rename.
    await maybeRenameDedicatedBotItemTab(runtime, item, 'Old title', 'New title')
    expect(reader.getRecord(DEDICATED_A)?.conversationName).toBe('#1 New title')
    await r.host.mutations.setUserConversationName(DEDICATED_A, 'My custom tab name', 'rename')
    await maybeRenameDedicatedBotItemTab(runtime, item, 'New title', 'Another title')
    expect(reader.getRecord(DEDICATED_A)?.conversationName).toBe('My custom tab name')

    // Linking a Home-Chat-bound automation retargets it to the dedicated item tab.
    automations.push(makeAuto('auto-wait-1', bot.id, HOME, true))
    automations.push(makeAuto('auto-other-chat', bot.id, NO_TASK_CHAT, true))
    const linkMethod = BOT_ITEMS_WRITE_METHODS.find((m) => m.name === 'bots.items.link')!
    await linkMethod.handler(
      { item: '1', refs: ['automation:auto-wait-1', 'automation:auto-other-chat'] },
      asStub<Parameters<typeof linkMethod.handler>[1]>(homeContext)
    )
    expect(updateAutomation).toHaveBeenCalledTimes(1)
    expect(automations[0]?.bot?.chat).toEqual({ sessionId: DEDICATED_A, homeIfGone: true })
    expect(automations[1]?.bot?.chat).toEqual({ sessionId: NO_TASK_CHAT })
  })
})
