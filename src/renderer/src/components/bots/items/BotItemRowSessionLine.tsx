// Compact one-line execution session status and jump trigger shown under an open item's title in
// the Items list, keeping row height identical to a placed-chat second line (16 px / leading-4).
import { ArrowUpRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../../shared/bot-types'
import { formatBotItemNumber, type BotItem } from '../../../../../shared/bots/items/bot-items'
import { botItemExecution } from '../../../../../shared/bots/bot-item-execution'
import { botItemWorkerRow } from '../../../../../shared/bots/items/bot-item-link-rows'
import { botChatTreeWorkerOpen } from '../chat-tree/BotChatTreeWorkerRow'
import { openBotSession } from '../chats/bot-session-open'
import { botItemChatTarget } from './opening/bot-item-chat-target'
import {
  BotItemExecutionStatusIcon,
  botItemExecutionStatusLabel,
  botItemExecutionStatusTone
} from './BotItemExecutionBar'

export function BotItemRowSessionLine({
  bot,
  item,
  place,
  tabbable
}: {
  bot: Bot
  item: BotItem
  place: string | null
  tabbable: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const execution = botItemExecution(item)
  if (!execution) {
    return null
  }
  const entry = execution.kind === 'live' ? execution.primary : execution.latest
  const phase = execution.kind === 'live' ? execution.primary.phase : execution.phase
  const statusLabel = botItemExecutionStatusLabel(phase, t)
  const extraLive = execution.kind === 'live' ? execution.entries.length - 1 : 0
  let targetLabel: string
  let hostLabel: string | null = null
  let open: (() => void) | undefined
  let tip: string
  if (entry) {
    const worker = botItemWorkerRow(entry.link)
    targetLabel = worker.title
    hostLabel = entry.link.host
    open = botChatTreeWorkerOpen(bot, worker)
    tip = [statusLabel, worker.title, hostLabel, entry.link.progressNote ?? null]
      .filter(Boolean)
      .join(' · ')
  } else {
    const chat = botItemChatTarget(bot, item)
    targetLabel = chat.isHome
      ? t('bots.items.homeChat', 'Home Chat')
      : (item.chat.title ?? t('bots.items.chatFallback', 'Chat'))
    open = chat.sessionId ? () => openBotSession(bot, chat.sessionId!) : undefined
    tip = `${statusLabel} · ${targetLabel}`
  }
  const actionLabel = t('bots.items.execution.openSession', 'Open session: {{title}}', {
    title: targetLabel
  })
  return (
    <span className="flex h-4 min-w-0 items-center">
      {/* Mirrors BotItemNumberColumn's exact width so the session line aligns flush with the title. */}
      <span
        aria-hidden
        className="invisible min-w-[calc(var(--bot-item-number-chars,3)*1ch+0.375rem)] shrink-0 pr-1.5 text-[13px] leading-4 tabular-nums select-none"
      >
        {formatBotItemNumber(item.number)}
      </span>
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <button
          type="button"
          data-bot-item-session-jump=""
          tabIndex={tabbable ? undefined : -1}
          disabled={!open}
          title={tip}
          aria-label={`${statusLabel} · ${actionLabel}`}
          onClick={(event) => {
            event.stopPropagation()
            open?.()
          }}
          className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-sm text-left text-xs leading-4 outline-none hover:underline focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-default disabled:no-underline"
        >
          <span className="flex size-3 shrink-0 items-center justify-center">
            <BotItemExecutionStatusIcon phase={phase} />
          </span>
          <span className={cn('shrink-0', botItemExecutionStatusTone(phase))}>{statusLabel}</span>
          <span aria-hidden className="shrink-0 text-muted-foreground">
            ·
          </span>
          <span className="min-w-0 truncate text-muted-foreground">{targetLabel}</span>
          {hostLabel ? (
            <span className="max-w-24 shrink-0 truncate text-2xs text-muted-foreground/80 @max-[320px]:hidden">
              · {hostLabel}
            </span>
          ) : null}
          {extraLive > 0 ? (
            <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">
              {t('bots.items.execution.moreLive', '+{{count}}', { count: extraLive })}
            </span>
          ) : null}
          {open ? (
            <ArrowUpRight className="size-3 shrink-0 text-muted-foreground" aria-hidden />
          ) : null}
        </button>
        {place ? (
          <span className="max-w-24 shrink-0 truncate text-2xs leading-4 text-muted-foreground/80 @max-[340px]:hidden">
            · {place}
          </span>
        ) : null}
      </span>
    </span>
  )
}
