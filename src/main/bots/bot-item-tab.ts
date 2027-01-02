// Dedicated side-chat tab per bot item created from a single bot's Home Chat:
// keeps each item's worker reports, comments, waits and dialogue out of Home Chat, and recycles
// silently once the item closes and nobody is viewing or holding an unsent draft in the tab.
import type { Bot } from '../../shared/bot-types'
import type { BotItemLinkView } from '../../shared/bots/items/bot-items'
import { isBotGroupMemberSession } from '../../shared/bots/groups/bot-group'
import { botHomeActsFor } from '../../shared/bots/chats/bot-home-of'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  type OrcaSessionAddress,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import type { RuntimeHostPart } from '../runtime/construction/runtime-host-part'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { StructuredChatHostPart } from '../runtime/session-tabs/chat/structured-chat-host-part'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botChatTakingMailNow } from '../runtime/rpc/methods/bots/chats/chat-reach'
import { closeBotSession, requireStructuredHost, startBotSession } from './chats/bot-chat-session'
import { botHomeOfChat } from './access/bot-conversation-acts-for'
import { noteBotItemWrite } from './items/bot-item-chat-notes'
import type { BotItemLinkInput } from './items/bot-items-input'
import type { BotItemsRemote } from './items/bot-items-ops'
import type { BotItemRecord } from './items/bot-items-schema'
import { showBotSessionTab } from './chats/bot-session-tab-show'

const MAX_ITEM_TAB_TITLE_CHARS = 64

/** Short tab title for a dedicated item chat tab: `#<number> <title>`, clipped cleanly. */
export function formatBotItemTabTitle(number: number, title: string): string {
  const clean = title.replace(/\s+/g, ' ').trim()
  const full = clean ? `#${number} ${clean}` : `#${number}`
  return full.length <= MAX_ITEM_TAB_TITLE_CHARS
    ? full
    : `${full.slice(0, MAX_ITEM_TAB_TITLE_CHARS - 1).trimEnd()}…`
}

/** Only single-bot Home Chat items (not group rooms, Slack threads, automations or explicit `--chat`)
 *  auto-open a dedicated item chat tab. */
export function shouldCreateDedicatedItemTab(input: {
  runtime: {
    parts?: {
      chatHost?: Partial<Pick<StructuredChatHostPart, 'ensureStructuredAgentSessionHost'>>
      host?: Partial<Pick<RuntimeHostPart, 'requireStore'>>
    }
  }
  sameBot: boolean
  explicitChat: string | undefined
  sourceKind: BotItemRecord['source']['kind']
  sessionId: string
  hasSlackOrigin: boolean
}): boolean {
  return (
    input.sameBot &&
    input.explicitChat === undefined &&
    input.sourceKind === 'home' &&
    !isBotGroupMemberSession(input.sessionId) &&
    !input.hasSlackOrigin &&
    typeof input.runtime.parts?.chatHost?.ensureStructuredAgentSessionHost === 'function' &&
    typeof input.runtime.parts?.host?.requireStore === 'function'
  )
}

export type PendingDedicatedBotItemTab = {
  sessionId: OrcaSessionId
  finalize: (
    store: Pick<BotItemsRemote, 'events'>,
    record: BotItemRecord,
    eventId: number | null,
    links: readonly BotItemLinkView[] | undefined
  ) => Promise<void>
  cleanup: () => Promise<void>
}

/** Creates an at-rest side chat in the bot's home; publishes its visible tab only after `store.add`
 *  commits so a refused add never leaves a stray tab behind. */
export async function createDedicatedBotItemTab(
  runtime: OrcaRuntimeService,
  bot: Bot,
  homeChatId: string
): Promise<PendingDedicatedBotItemTab> {
  const homeOf = botHomeOfChat(runtime, bot, homeChatId)
  const sessionId = await startBotSession(runtime, bot, {
    background: true,
    actsFor: { actsFor: botHomeActsFor(bot, homeOf) }
  })
  if (!isOrcaSessionId(sessionId)) {
    throw new Error(`Dedicated item chat session id is invalid: ${sessionId}`)
  }
  return {
    sessionId,
    finalize: async (store, record, eventId, links) => {
      const tabTitle = formatBotItemTabTitle(record.number, record.title)
      await (
        await requireStructuredHost(runtime)
      ).mutations
        .setUserConversationName(sessionId, tabTitle, 'rename')
        .catch((error: unknown) => console.warn('[bots] could not name dedicated item tab', error))
      await showBotSessionTab(runtime.parts.chats, bot, sessionId, { activate: false }).catch(
        (error: unknown) => console.warn('[bots] could not show dedicated item tab', error)
      )
      if (eventId !== null) {
        await noteBotItemWrite(store, sessionId, record, eventId, links).catch((error: unknown) =>
          console.warn('[bots] could not seed note in dedicated item tab', error)
        )
      }
    },
    cleanup: async () => {
      await closeBotSession(runtime, sessionId, 'bot-request-refused').catch((error: unknown) =>
        console.warn('[bots] could not clean up unused dedicated item tab', error)
      )
    }
  }
}

/** Syncs a dedicated item tab's auto-generated title when the item itself is renamed, preserving any
 *  custom name the owner set manually. */
export async function maybeRenameDedicatedBotItemTab(
  runtime: OrcaRuntimeService,
  item: Pick<BotItemRecord, 'number' | 'chatId' | 'source' | 'ownerBotId'>,
  previousTitle: string,
  nextTitle: string
): Promise<void> {
  if (!item.source.dedicatedTab || previousTitle === nextTitle) {
    return
  }
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === item.ownerBotId)
  const target = bot ? botChatTakingMailNow(runtime, bot, item.chatId) : null
  if (!target) {
    return
  }
  const currentName = readAgentSessionRecordStore()?.getRecord(target.sessionId)?.conversationName
  if (currentName && currentName !== formatBotItemTabTitle(item.number, previousTitle)) {
    return
  }
  await (
    await requireStructuredHost(runtime)
  ).mutations
    .setUserConversationName(
      target.sessionId,
      formatBotItemTabTitle(item.number, nextTitle),
      'rename'
    )
    .catch((error: unknown) => console.warn('[bots] could not rename dedicated item tab', error))
}

/** Resolves an item's live dedicated chat session when owned by `botId` and currently open for mail. */
export function dedicatedItemTabSessionForItem(
  runtime: OrcaRuntimeService,
  item: Pick<BotItemRecord, 'ownerBotId' | 'chatId' | 'source'>,
  botId: string
): { sessionId: OrcaSessionId; address: OrcaSessionAddress } | null {
  if (!item.source.dedicatedTab || item.ownerBotId !== botId) {
    return null
  }
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
  if (!bot) {
    return null
  }
  const live = botChatTakingMailNow(runtime, bot, item.chatId)
  if (!live || !isOrcaSessionId(live.sessionId)) {
    return null
  }
  return { sessionId: live.sessionId, address: formatOrcaSessionAddress(live.sessionId) }
}

/** Keeps waits/automations linked to a dedicated-tab item reporting inside that item's tab instead
 *  of Home Chat when created from Home Chat. */
export async function retargetLinkedAutomationsToItemTab(
  runtime: OrcaRuntimeService,
  item: Pick<BotItemRecord, 'ownerBotId' | 'chatId' | 'source'>,
  writerChatId: string,
  links: readonly BotItemLinkInput[]
): Promise<void> {
  const automations = runtime.parts.commands?.automations
  if (
    !item.source.dedicatedTab ||
    item.chatId === writerChatId ||
    typeof automations?.update !== 'function'
  ) {
    return
  }
  if (!dedicatedItemTabSessionForItem(runtime, item, item.ownerBotId)) {
    return
  }
  for (const link of links) {
    if (link.kind !== 'automation') {
      continue
    }
    try {
      const automation = automations.show(link.ref)
      const target = automation.bot
      if (!target || target.botId !== item.ownerBotId || target.runsIn !== 'chat') {
        continue
      }
      if (target.chat && target.chat.sessionId !== writerChatId) {
        continue
      }
      await automations.update(automation.id, {
        bot: {
          ...target,
          runsIn: 'chat',
          chat: { ...target.chat, sessionId: item.chatId, homeIfGone: true }
        }
      })
    } catch (error) {
      console.warn('[bots] could not retarget linked automation to dedicated item tab', error)
    }
  }
}

// Per-session unsent composer drafts reported by open renderer windows, keyed by sender id so a
// closed window cannot hold drafts open forever.
const unsentDraftHolders = new Map<string, Set<number>>()

export function setStructuredSessionUnsentDraft(
  senderId: number,
  sessionId: string,
  hasDraft: boolean
): boolean {
  let holders = unsentDraftHolders.get(sessionId)
  if (hasDraft) {
    if (!holders) {
      holders = new Set()
      unsentDraftHolders.set(sessionId, holders)
    }
    holders.add(senderId)
    return false
  }
  if (!holders?.delete(senderId)) {
    return false
  }
  if (holders.size === 0) {
    unsentDraftHolders.delete(sessionId)
    return true
  }
  return false
}

export function clearStructuredSessionUnsentDraftsForSender(senderId: number): string[] {
  const cleared: string[] = []
  for (const [sessionId, holders] of unsentDraftHolders) {
    if (holders.delete(senderId) && holders.size === 0) {
      unsentDraftHolders.delete(sessionId)
      cleared.push(sessionId)
    }
  }
  return cleared
}

export function hasStructuredSessionUnsentDraft(sessionIds: readonly string[]): boolean {
  return sessionIds.some((sessionId) => (unsentDraftHolders.get(sessionId)?.size ?? 0) > 0)
}

export function resetStructuredSessionUnsentDraftsForTests(): void {
  unsentDraftHolders.clear()
}
