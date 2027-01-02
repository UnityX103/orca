// Automatically closes a finished bot side chat when it is idle, tabless, and owes nothing.
import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import type { RuntimeBotsPart } from '../../runtime/agent-session/runtime-bots-part'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import type { Bot } from '../../../shared/bot-types'
import { isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'
import { botHomeOfSession } from '../../../shared/bots/chats/bot-home-of'
import { botOfHomeWorkspace } from '../../../shared/bots/workspaces/bot-homes'
import { findLinkForSession } from '../../external-conversations/external-conversation-links'
import {
  journalSqlReads,
  personSentAfter
} from '../../native-chat/agent-session-journal/journal-sql-reads'
import { readStructuredAgentSessionDetachedJobs } from '../../native-chat/agent-session-wire/termination/structured-agent-session-detached-jobs'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { closeStructuredAgentSessionChild } from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import { isHeldInTeammateTab } from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-guard'
import type { RuntimeHostPart } from '../../runtime/construction/runtime-host-part'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  canonicalOrcaSessionId,
  createChatOrcaSessionIdResolver
} from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession,
  type AgentSessionRecordReader
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { isBotBackgroundRun } from '../automations/bot-background-run-records'
import {
  hasQueuedRecoverableSubmission,
  isProtectedBackgroundRun
} from './bot-finished-chat-eligibility'
import { hasStructuredSessionUnsentDraft } from '../bot-item-tab'
import { botOfSession } from './bot-session-tabs'
import { sideChatOwesNoRunsOrAutomations } from '../runs/bot-side-chat-handover'

export type FinishedBotChatCloseReason = 'task' | 'quiet'

export const QUIET_BOT_CHAT_CLOSE_MS = 7 * 24 * 60 * 60 * 1000

export const botChatLastActivityAt = (
  record: Pick<AgentSessionRecord, 'createdAt' | 'lastTurn' | 'reopenedAt'>
): number => Math.max(record.createdAt, record.lastTurn?.at ?? 0, record.reopenedAt ?? 0)

export const hostNow = (host: StructuredAgentSessionHost): number => host.deps.now?.() ?? Date.now()

export const botKeepsFinishedChats = (runtime: OrcaRuntimeService, bot: Bot): boolean =>
  botWorkChoiceTexts(runtime.parts.bots.records.workChoices(bot)).questions.keepsFinishedChats

export const sideChatOwesNothingSync = (
  runtime: OrcaRuntimeService,
  botId: string,
  fromIds: readonly OrcaSessionId[],
  matchIds: ReadonlySet<string>,
  only?: 'unfinished'
): boolean => {
  const db = runtime.parts.orchestration.getExistingOrchestrationDb()
  return sideChatOwesNoRunsOrAutomations(
    db,
    runtime.parts.commands.automations.list(),
    botId,
    fromIds,
    matchIds,
    only
  )
}

export function isThreadLinkedChat(
  runtime: {
    parts: {
      bots: Partial<Pick<RuntimeBotsPart, 'getExternalConversationSeam'>>
      host: Pick<RuntimeHostPart, 'requireStore'>
    }
  },
  ids: readonly string[]
): boolean {
  const seam = runtime.parts.bots.getExternalConversationSeam?.()
  if (seam && ids.some((id) => Boolean(seam.linkForSession(id)))) {
    return true
  }
  try {
    const store = runtime.parts.host.requireStore()
    if (ids.some((id) => Boolean(findLinkForSession(store, id)))) {
      return true
    }
  } catch {
    // Store not ready; fall back to seam check above.
  }
  return false
}

export type CloseableBotChat = {
  sessionId: OrcaSessionId
  lastActivityAt: number
  fromIds: OrcaSessionId[]
  matchIds: ReadonlySet<string>
  backgroundRun: boolean
  tabHeld: boolean
}

export type CloseableBotChatOptions = {
  /** Dedicated item tabs may auto-close once idle on `'task'` closes; startup sweeps keep tabs. */
  allowDedicatedTab?: boolean
}

/** The side chat running `chatId` in the bot's home on this host, unless it is a Home Chat, group
 *  member, protected background run, thread-linked chat, or held by a teammate tab or unsent draft. */
export function closeableBotChat(
  runtime: OrcaRuntimeService,
  host: StructuredAgentSessionHost,
  bot: Bot,
  store: AgentSessionRecordReader,
  chatId: string,
  why: FinishedBotChatCloseReason,
  teammateTabs?: ReadonlySet<string>,
  options?: CloseableBotChatOptions
): CloseableBotChat | null {
  const resolved = resolveLineageRunningSession(store, chatId)
  if (resolved.kind !== 'here') {
    return null
  }
  const { record, sessionId } = resolved
  if (!isOrcaSessionId(sessionId) || host.reads.subscriberCount(sessionId) > 0) {
    return null
  }
  const rootId = canonicalOrcaSessionId(sessionId, store)
  const fromIds = [...new Set([rootId, sessionId])]
  const matchIds = new Set<string>([...fromIds, chatId])
  const chatIds = [...matchIds]
  const backgroundRun = isBotBackgroundRun(runtime.parts.bots.lookAround, record)
  const tabHeld = !host.deps.store.isSessionInBackground(sessionId)
  const allowTab = why === 'task' && options?.allowDedicatedTab !== false
  if (
    botHomeOfSession(bot, rootId, createChatOrcaSessionIdResolver(store)) !== null ||
    isBotGroupMemberSession(sessionId) ||
    isBotGroupMemberSession(rootId) ||
    !botOfHomeWorkspace([bot], record.location.workspaceId) ||
    (backgroundRun &&
      (why !== 'quiet' ||
        isProtectedBackgroundRun(runtime.parts.bots.lookAround, bot.id, record, chatIds))) ||
    isHeldInTeammateTab(sessionId, runtime.parts.chats, teammateTabs) ||
    (tabHeld && !allowTab) ||
    hasStructuredSessionUnsentDraft(chatIds)
  ) {
    return null
  }
  return isThreadLinkedChat(runtime, chatIds)
    ? null
    : {
        sessionId,
        lastActivityAt: botChatLastActivityAt(record),
        fromIds,
        matchIds,
        backgroundRun,
        tabHeld
      }
}

/** When the newest of `ids`' closed items closed; null when none has a close time. */
export function newestItemCloseAt(
  ids: readonly string[],
  lastClosedAt: Readonly<Record<string, number>>
): number | null {
  const closedAt = ids.flatMap((id) => lastClosedAt[id] ?? [])
  return closedAt.length === 0 ? null : Math.max(...closedAt)
}

/** Any reopen counts, also one Orca makes to deliver a prompt to a closed chat: the chat then stays
 *  until a later item closes in it. Closing its tab backgrounds a bot chat rather than closing it,
 *  so it then waits in the bot's Activity until the 7-day quiet close. */
const reopenedSince = (record: Pick<AgentSessionRecord, 'reopenedAt'>, closedAt: number) =>
  (record.reopenedAt ?? 0) > closedAt

/** Keep a chat open if its tab reopened or the agent accepted a person's send after the cutoff. */
export async function botChatInUseSince(
  host: StructuredAgentSessionHost,
  store: AgentSessionRecordReader,
  sessionId: OrcaSessionId,
  cutoff: number
): Promise<boolean> {
  const live = resolveLineageRunningSession(store, sessionId)
  if (live.kind === 'here' && reopenedSince(live.record, cutoff)) {
    return true
  }
  try {
    // A reader-pool read: host.journalReads would open an unloaded conversation.
    return await personSentAfter(
      journalSqlReads(host.deps.journalDatabase.readers, sessionId),
      cutoff
    )
  } catch {
    // Also a legacy chat not yet converted to SQL ("needs conversion"): its sends are unknown, so
    // it stays open until conversion.
    return true
  }
}

/** Closes a finished bot side chat through the normal idle-gated close path when it owes nothing
 *  and nobody is viewing it. Returns true only when the chat was closed. */
export async function closeFinishedBotChat(
  runtime: OrcaRuntimeService,
  botId: string,
  chatId: string,
  why: FinishedBotChatCloseReason,
  teammateTabs?: ReadonlySet<string>
): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  if (!host || host.deps.store.readOnly || !isOrcaSessionId(chatId)) {
    return false
  }
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
  if (!bot) {
    return false
  }
  const store = readAgentSessionRecordStore()
  if (!store) {
    return false
  }
  const chat = closeableBotChat(runtime, host, bot, store, chatId, why, teammateTabs)
  if (
    !chat ||
    (why === 'quiet' && hostNow(host) - chat.lastActivityAt < QUIET_BOT_CHAT_CLOSE_MS) ||
    !sideChatOwesNothingSync(runtime, bot.id, chat.fromIds, chat.matchIds)
  ) {
    return false
  }
  return closeIdleFinishedChat(runtime, host, bot, store, chat, why)
}

/** Re-checks a bot session after its last viewer leaves or its unsent composer draft clears. */
export async function closeFinishedBotChatIfIdle(
  runtime: OrcaRuntimeService,
  sessionId: string
): Promise<boolean> {
  const bot = botOfSession(runtime.parts.bots.records, sessionId, getStructuredAgentSessionHost())
  return bot ? closeFinishedBotChat(runtime, bot.id, sessionId, 'task') : false
}

/** The items, queued-input and idle-gated close steps for a chat `closeableBotChat` admitted. */
export async function closeIdleFinishedChat(
  runtime: OrcaRuntimeService,
  host: StructuredAgentSessionHost,
  bot: Bot,
  store: AgentSessionRecordReader,
  { sessionId, fromIds, matchIds, backgroundRun, tabHeld }: CloseableBotChat,
  why: FinishedBotChatCloseReason
): Promise<boolean> {
  if (!backgroundRun && botKeepsFinishedChats(runtime, bot)) {
    return false
  }
  const chatIds = [...matchIds]
  const itemsRev = runtime.parts.bots.botItems?.itemWrites?.value
  let taskClosedAt: number | null = null
  let isDedicatedItemTab = false
  if (why === 'task') {
    const itemsStore = await runtime.parts.bots.botItems?.existingStore?.().catch(() => null)
    if (!itemsStore) {
      return false
    }
    try {
      const { withOpenItems, lastClosedAt, dedicatedTabChats } = await itemsStore.chatsHoldingItems(
        bot.id,
        chatIds
      )
      isDedicatedItemTab = chatIds.some((id) => dedicatedTabChats.includes(id))
      if (tabHeld && !isDedicatedItemTab) {
        return false
      }
      taskClosedAt = newestItemCloseAt(chatIds, lastClosedAt)
      if (
        withOpenItems.length > 0 ||
        taskClosedAt === null ||
        (await botChatInUseSince(host, store, sessionId, taskClosedAt))
      ) {
        return false
      }
    } catch {
      return false
    }
  } else if (runtime.parts.bots.botItems?.existingStore) {
    if (tabHeld) {
      return false
    }
    try {
      const itemsStore = await runtime.parts.bots.botItems.existingStore()
      if (itemsStore) {
        const open = await itemsStore.openInChats(bot.id, chatIds, 1)
        if (open.total !== 0) {
          return false
        }
      }
    } catch {
      return false
    }
  }
  if (
    hasStructuredSessionUnsentDraft(chatIds) ||
    (await hasQueuedRecoverableSubmission(host, sessionId)) ||
    (await readStructuredAgentSessionDetachedJobs(host.deps, sessionId)) !== 'none'
  ) {
    return false
  }
  const recheck = (): boolean => {
    const live = resolveLineageRunningSession(store, sessionId)
    return (
      live.kind === 'here' &&
      live.sessionId === sessionId &&
      // A reopen during the reads above keeps a task chat.
      (taskClosedAt === null || !reopenedSince(live.record, taskClosedAt)) &&
      host.reads.subscriberCount(sessionId) === 0 &&
      !hasStructuredSessionUnsentDraft(chatIds) &&
      !isHeldInTeammateTab(sessionId, runtime.parts.chats) &&
      (why !== 'quiet' ||
        hostNow(host) - botChatLastActivityAt(live.record) >= QUIET_BOT_CHAT_CLOSE_MS) &&
      (!backgroundRun ||
        !isProtectedBackgroundRun(runtime.parts.bots.lookAround, bot.id, live.record, chatIds)) &&
      runtime.parts.bots.botItems?.itemWrites?.value === itemsRev &&
      !isThreadLinkedChat(runtime, chatIds) &&
      sideChatOwesNothingSync(runtime, bot.id, fromIds, matchIds)
    )
  }
  const outcome = await closeStructuredAgentSessionChild(sessionId, {
    evictedBy: 'bot-chat-finished',
    runtime,
    admitClose: (work) => work.state === 'idle' && recheck(),
    // An accepted follow-up can precede the saved turn.
    keepPersonInputAfter: taskClosedAt ?? hostNow(host) - QUIET_BOT_CHAT_CLOSE_MS,
    ...(tabHeld && isDedicatedItemTab ? { closesHeldTab: true as const } : {})
  })
  return outcome.stopped
}
