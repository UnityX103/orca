// `worker-start --item`: the start names the item as its origin, honored from any agent's own chat on this
// computer (never a worker or background run), on an open item; the worker is the caller's own. The Dispatch then keeps
// `bot-item:<uid>`, and the items host links it from orchestration's own record.
import { isOpenBotItemStatus } from '../../../../../../shared/bots/items/bot-items'
import type {
  OrcaSessionAddress,
  OrcaSessionId
} from '../../../../../../shared/agent-session/identity/orca-session-address'
import { BotItemError } from '../../../../../bots/items/bot-item-error'
import { dedicatedItemTabSessionForItem } from '../../../../../bots/bot-item-tab'
import { assertBotItemLinkRoom } from '../../../../../bots/items/bot-items-input'
import { lineageAncestors } from '../../../../../bots/items/bot-item-dispatch-facts'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { RpcContext } from '../../../core'
import { itemsWriter } from './items-caller'
import { resolveItem } from './write-support'

export const BOT_ITEM_ORIGIN_PREFIX = 'bot-item:'

/** What worker-start's receipt names, so a wrong `--item` number is seen at once. */
export type LinkedBotItem = { number: number; title: string; chatTitle: string | null }

/** The checked origin to record, `bot-item:<uid>`, and the item it links; refused for anything else. */
export async function checkedWorkerOrigin(
  origin: string,
  context: Pick<RpcContext, 'runtime' | 'orchestrationCaller'>,
  /** A follow-up's Dispatch: a chain the item links already adds no link. */
  followUpOf?: string
): Promise<{
  origin: string
  itemUid: string
  linkedItem: LinkedBotItem
  dedicatedChat?: { sessionId: OrcaSessionId; address: OrcaSessionAddress }
}> {
  if (!origin.startsWith(BOT_ITEM_ORIGIN_PREFIX)) {
    throw new BotItemError('invalid_argument', 'A worker origin is set by `worker-start --item`.')
  }
  context.runtime.bots.assertEnabled()
  const sessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId ?? undefined
  // The caller's session comes from its credentials, not its say-so.
  const writer = itemsWriter(sessionId, { runtime: context.runtime, pairedDeviceId: undefined })
  const store = context.runtime.botItems.store()
  const item = await resolveItem(store, origin.slice(BOT_ITEM_ORIGIN_PREFIX.length))
  if (!isOpenBotItemStatus(item.status)) {
    const closed = item.status === 'done' ? 'done' : 'canceled'
    throw new BotItemError(
      'item_closed',
      item.ownerBotId === writer.bot.id
        ? `Item ${item.number} is ${closed}; reopen it with \`orca bot item set ${item.number} --status in-progress\`, or add a new one.`
        : `Item ${item.number} is ${closed}. Ask its bot.`
    )
  }
  // Refused before the worker starts: a full item would leave it running unlinked.
  const links = await store.links(item.uid)
  const continues = followUpOf
    ? lineageAncestors(context.runtime.getOrchestrationDb(), followUpOf)
    : []
  if (!links.some((link) => link.kind === 'dispatch' && continues.includes(link.ref))) {
    assertBotItemLinkRoom(links.length)
  }
  const dedicatedChat =
    item.ownerBotId === writer.bot.id && item.chatId !== writer.actor.chatId
      ? dedicatedItemTabSessionForItem(context.runtime, item, writer.bot.id)
      : null
  return {
    origin: `${BOT_ITEM_ORIGIN_PREFIX}${item.uid}`,
    itemUid: item.uid,
    linkedItem: {
      number: item.number,
      title: item.title,
      chatTitle: context.runtime.botItems.owningChat(item).title
    },
    ...(dedicatedChat ? { dedicatedChat } : {})
  }
}

/** Stamps the checked origin onto worker-start params and defaults a new task's title to the item's title. */
export function withCheckedWorkerOrigin<
  T extends { task?: string; retryOf?: string; taskTitle?: string; origin?: string }
>(params: T, checked: { origin: string; linkedItem: LinkedBotItem } | undefined): T {
  if (!checked) {
    return params
  }
  const itemTaskTitle =
    !params.task && !params.retryOf && !params.taskTitle?.trim()
      ? checked.linkedItem.title.trim() || undefined
      : undefined
  return {
    ...params,
    origin: checked.origin,
    ...(itemTaskTitle ? { taskTitle: itemTaskTitle } : {})
  }
}

/** Routes a Home Chat worker-start for a dedicated-tab item to that item's tab so reports land there. */
export function routeWorkerStartToDedicatedTab<
  C extends { orchestrationCaller?: OrchestrationEntryCaller },
  T extends {
    task?: string
    retryOf?: string
    taskTitle?: string
    origin?: string
    run?: string
    from?: string
  }
>(
  ctx: C,
  checked: Awaited<ReturnType<typeof checkedWorkerOrigin>> | undefined,
  followUp: unknown,
  startParams: T
): { ctx: C; params: T } {
  const withOrigin = withCheckedWorkerOrigin(startParams, checked)
  const callerSession = sessionCallerOf(ctx.orchestrationCaller)
  const dedicated =
    callerSession && checked?.dedicatedChat && !followUp && startParams.run === undefined
      ? checked.dedicatedChat
      : undefined
  if (!dedicated || !callerSession) {
    return { ctx, params: withOrigin }
  }
  const caller: OrchestrationEntryCaller = {
    address: dedicated.address,
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: dedicated.sessionId,
    sessionId: dedicated.sessionId,
    workspaceId: callerSession.workspaceId
  }
  return {
    ctx: { ...ctx, orchestrationCaller: caller },
    params: { ...withOrigin, from: dedicated.address }
  }
}
