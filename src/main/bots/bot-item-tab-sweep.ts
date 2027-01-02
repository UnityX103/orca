// Bounded sweep of visible dedicated item tabs whose items have all closed (piggybacks on the
// existing 5-minute idle sweep so late worker/automation completions recycle without new timers).
import type { Bot } from '../../shared/bot-types'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { isHeldInTeammateTab } from '../runtime/agent-session/lifecycle/structured-agent-session-tab-guard'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { createCanonicalOrcaSessionResolver } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  clearedInto,
  conversationRecordReader
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { closeFinishedBotChat, newestItemCloseAt } from './chats/bot-finished-chat-close'
import { hasStructuredSessionUnsentDraft } from './bot-item-tab'

const DEDICATED_ITEM_TAB_SWEEP_LIMIT = 200

export async function closeFinishedDedicatedItemTabs(
  runtime: OrcaRuntimeService,
  limit = DEDICATED_ITEM_TAB_SWEEP_LIMIT
): Promise<number> {
  const host = getStructuredAgentSessionHost()
  if (!host || host.deps.store.readOnly) {
    return 0
  }
  const itemsStore = await runtime.parts.bots.botItems?.existingStore?.().catch(() => null)
  if (!itemsStore) {
    return 0
  }
  const store = host.deps.store
  const bots = runtime.parts.bots.records.list()
  const botByHome = new Map<string, Bot>(
    bots.map((bot) => [folderWorkspaceKey(bot.folderWorkspaceId), bot])
  )
  const lineageRootOf = createCanonicalOrcaSessionResolver(conversationRecordReader(store))
  const teammateTabs = runtime.parts.chats.teammateChatTabSessionIds?.()
  const visibleByBot = new Map<Bot, { sessionId: OrcaSessionId; ids: OrcaSessionId[] }[]>()
  for (const visibleId of store.listVisibleSessionIds()) {
    if (!isOrcaSessionId(visibleId)) {
      continue
    }
    const record = store.getConversation(visibleId)
    const bot =
      record && clearedInto(record) === null
        ? botByHome.get(record.location.workspaceId)
        : undefined
    if (
      !bot ||
      host.reads.subscriberCount(visibleId) > 0 ||
      isHeldInTeammateTab(visibleId, runtime.parts.chats, teammateTabs)
    ) {
      continue
    }
    const ids = [...new Set([lineageRootOf(visibleId), visibleId])]
    if (hasStructuredSessionUnsentDraft(ids)) {
      continue
    }
    const entries = visibleByBot.get(bot) ?? []
    entries.push({ sessionId: visibleId, ids })
    visibleByBot.set(bot, entries)
  }
  let closed = 0
  let checked = 0
  for (const [bot, entries] of visibleByBot) {
    if (checked >= limit) {
      break
    }
    const held = await itemsStore
      .chatsHoldingItems(
        bot.id,
        entries.flatMap((entry) => entry.ids)
      )
      .catch(() => null)
    if (!held || held.dedicatedTabChats.length === 0) {
      continue
    }
    const withOpen = new Set(held.withOpenItems)
    const dedicated = new Set(held.dedicatedTabChats)
    for (const { sessionId, ids } of entries) {
      if (checked >= limit) {
        break
      }
      if (
        ids.some((id) => withOpen.has(id)) ||
        !ids.some((id) => dedicated.has(id)) ||
        newestItemCloseAt(ids, held.lastClosedAt) === null
      ) {
        continue
      }
      checked += 1
      try {
        if (await closeFinishedBotChat(runtime, bot.id, sessionId, 'task', teammateTabs)) {
          closed += 1
        }
      } catch (error: unknown) {
        host.deps.logger.warn('closing finished dedicated item tab failed', {
          scope: 'bot-finished-chat-close',
          sessionId,
          error
        })
      }
    }
  }
  return closed
}
