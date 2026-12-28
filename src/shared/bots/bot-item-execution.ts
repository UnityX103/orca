// What session is currently executing an item (or why none is while the item stays In progress),
// shared by the item detail header's top execution bar and each row in the Items list.
import {
  botItemLinksOnePerChain,
  isLiveBotItemWorker,
  type BotItem,
  type BotItemLinkView
} from './items/bot-items'

export type BotItemDispatchLink = Extract<BotItemLinkView, { kind: 'dispatch' }>

export type BotItemLiveExecutionPhase = 'running' | 'idle' | 'unreachable'
export type BotItemInactiveExecutionPhase = 'ended' | 'stopped' | 'none'
export type BotItemExecutionPhase = BotItemLiveExecutionPhase | BotItemInactiveExecutionPhase

export type BotItemLiveExecutionEntry = {
  phase: BotItemLiveExecutionPhase
  link: BotItemDispatchLink
  key: string
}

export type BotItemSettledExecutionEntry = {
  phase: 'ended' | 'stopped'
  link: BotItemDispatchLink
  key: string
}

export type BotItemExecutionSummary =
  | {
      kind: 'live'
      /** Active workers first, then idle/stalled, then unreachable; newest first within each tier. */
      entries: readonly BotItemLiveExecutionEntry[]
      primary: BotItemLiveExecutionEntry
    }
  | {
      kind: 'inactive'
      phase: BotItemInactiveExecutionPhase
      /** Latest non-missing worker that already finished/stopped, when one exists to jump to. */
      latest: BotItemSettledExecutionEntry | null
    }

/** Maximum live sessions promoted into the item header's top execution bar; extras stay in Links. */
export const BOT_ITEM_HEADER_LIVE_SESSIONS_MAX = 2

function livePhase(link: BotItemDispatchLink): BotItemLiveExecutionPhase {
  if (link.state === 'unknown') {
    return 'unreachable'
  }
  return link.idle ? 'idle' : 'running'
}

function liveRank(phase: BotItemLiveExecutionPhase): number {
  return phase === 'running' ? 0 : phase === 'idle' ? 1 : 2
}

function dispatchTimestamp(link: BotItemDispatchLink): number {
  return link.settledAt ?? link.startedAt ?? -1
}

/** Execution summary for the top bar and list row; null when the item is not In progress and has no live worker. */
export function botItemExecution(
  item: Pick<BotItem, 'status' | 'links'>
): BotItemExecutionSummary | null {
  const workers = botItemLinksOnePerChain(item.links).filter(
    (link): link is BotItemDispatchLink => link.kind === 'dispatch'
  )
  const live = workers
    .filter((link) => isLiveBotItemWorker(link.state))
    .map((link): BotItemLiveExecutionEntry => ({
      phase: livePhase(link),
      link,
      key: `dispatch:${link.ref}`
    }))
    .sort(
      (a, b) =>
        liveRank(a.phase) - liveRank(b.phase) ||
        dispatchTimestamp(b.link) - dispatchTimestamp(a.link)
    )
  if (live.length > 0) {
    return {
      kind: 'live',
      entries: live,
      primary: live[0]!
    }
  }
  if (item.status !== 'working') {
    return null
  }
  const latestLink =
    workers
      .filter((link) => link.state !== 'missing')
      .sort((a, b) => dispatchTimestamp(b) - dispatchTimestamp(a))[0] ?? null
  if (!latestLink) {
    return { kind: 'inactive', phase: 'none', latest: null }
  }
  const phase = latestLink.state === 'completed' ? 'ended' : 'stopped'
  return {
    kind: 'inactive',
    phase,
    latest: { phase, link: latestLink, key: `dispatch:${latestLink.ref}` }
  }
}

/** Row keys rendered in the top execution bar so BotItemLinkChips does not duplicate them below. */
export function botItemPromotedExecutionKeys(
  summary: BotItemExecutionSummary | null
): ReadonlySet<string> {
  if (!summary) {
    return new Set()
  }
  if (summary.kind === 'live') {
    return new Set(
      summary.entries.slice(0, BOT_ITEM_HEADER_LIVE_SESSIONS_MAX).map((entry) => entry.key)
    )
  }
  return summary.latest ? new Set([summary.latest.key]) : new Set()
}

/** Compact value key for memoized row equality: changes only when the row's execution line would change. */
export function botItemRowExecutionKey(
  item: Pick<BotItem, 'status' | 'links'>,
  options: { stale?: boolean; snoozed?: boolean } = {}
): string | null {
  if (options.stale || options.snoozed || item.status === 'done' || item.status === 'canceled') {
    return null
  }
  const summary = botItemExecution(item)
  if (!summary) {
    return null
  }
  if (summary.kind === 'live') {
    const { phase, link } = summary.primary
    return `live:${phase}:${link.latest ?? link.ref}:${link.title ?? ''}:${link.host ?? ''}:${link.hostEnvironmentId ?? ''}:${summary.entries.length}`
  }
  const latest = summary.latest?.link
  return latest
    ? `inactive:${summary.phase}:${latest.latest ?? latest.ref}:${latest.title ?? ''}:${latest.host ?? ''}:${latest.hostEnvironmentId ?? ''}`
    : `inactive:${summary.phase}`
}
