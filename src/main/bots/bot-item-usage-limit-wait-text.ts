import { tuiAgentDisplayName } from '../../shared/agent-launch/catalog/tui-agent-display-names'

/** A session's stop: its agent, when it ends (Orca's continue, else the reset) and whether Orca
 *  continues it. */
export type BotUsageLimitCut = { agent: string; at: number; auto: boolean }

/** What an item waits on when every live worker (by its session) is stopped; null when one isn't, or
 *  none is live. */
export function botItemUsageLimitWaitText(
  liveSessions: readonly (string | null)[],
  cuts: ReadonlyMap<string, BotUsageLimitCut>,
  locale?: string
): string | null {
  const stops = liveSessions.map((id) => (id === null ? undefined : cuts.get(id)))
  if (stops.length === 0 || stops.some((stop) => stop === undefined)) {
    return null
  }
  const soonest = stops.reduce((a, b) => (b!.at < a!.at ? b : a))!
  const agent = tuiAgentDisplayName(soonest.agent) ?? soonest.agent
  const when = new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  }).format(new Date(soonest.at))
  return soonest.auto ? `${agent} continues ${when}` : `${agent} usage resets ${when}`
}
