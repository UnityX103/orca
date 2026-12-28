// Top-of-item execution session status and one-click session-tab jump, placed at the very top of
// BotItemHeader so running, idle/stalled, or missing execution sessions are immediately visible.
import { ArrowUpRight, Square } from 'lucide-react'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { botTarget } from '@/lib/bot-hosts'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../../shared/bot-types'
import {
  BOT_ITEM_HEADER_LIVE_SESSIONS_MAX,
  type BotItemDispatchLink,
  type BotItemExecutionPhase,
  type BotItemExecutionSummary
} from '../../../../../shared/bots/bot-item-execution'
import { botItemWorkerRow } from '../../../../../shared/bots/items/bot-item-link-rows'
import {
  botChatTreeWorkerOpen,
  botChatTreeWorkerRunning,
  WorkerStateIcon
} from '../chat-tree/BotChatTreeWorkerRow'
import { openBotSession } from '../chats/bot-session-open'
import { useWorkerStop, WorkerActivityDetails } from '../work/WorkerActivityRow'
import type { BotItemChatTarget } from './opening/bot-item-chat-target'
import { useBotItemLinkOpened } from './links/bot-item-link-opened'

export function BotItemExecutionStatusIcon({
  phase
}: {
  phase: BotItemExecutionPhase
}): React.JSX.Element {
  switch (phase) {
    case 'running':
      return <WorkerStateIcon state="running" />
    case 'idle':
    case 'none':
      return <AgentStateDot state="idle" size="md" title={null} />
    case 'unreachable':
      return <WorkerStateIcon state="unreachable" />
    case 'ended':
      return <WorkerStateIcon state="done" />
    case 'stopped':
      return <WorkerStateIcon state="failed" />
  }
}

export function botItemExecutionStatusLabel(phase: BotItemExecutionPhase, t: Translate): string {
  switch (phase) {
    case 'running':
      return t('bots.items.execution.running', 'Running')
    case 'idle':
      return t('bots.items.execution.idle', 'Idle')
    case 'unreachable':
      return t('bots.items.execution.unreachable', 'Status unknown')
    case 'ended':
      return t('bots.items.execution.ended', 'Session ended')
    case 'stopped':
      return t('bots.items.execution.stopped', 'Session stopped')
    case 'none':
      return t('bots.items.execution.none', 'No running session')
  }
}

export function botItemExecutionStatusTone(phase: BotItemExecutionPhase): string {
  switch (phase) {
    case 'running':
      return 'font-medium text-agent-working-text'
    case 'stopped':
      return 'font-medium text-destructive'
    case 'idle':
    case 'unreachable':
    case 'ended':
    case 'none':
      return 'font-medium text-muted-foreground'
  }
}

export function BotItemExecutionBar({
  bot,
  execution,
  chat,
  chatTitle
}: {
  bot: Bot
  execution: BotItemExecutionSummary | null
  chat: BotItemChatTarget
  chatTitle: string
}): React.JSX.Element | null {
  if (!execution) {
    return null
  }
  if (execution.kind === 'live') {
    const shown = execution.entries.slice(0, BOT_ITEM_HEADER_LIVE_SESSIONS_MAX)
    return (
      <div data-bot-item-execution-bar="" className="flex min-w-0 flex-col gap-1">
        {shown.map((entry) => (
          <WorkerExecutionRow
            key={entry.key}
            bot={bot}
            chatTitle={chatTitle}
            phase={entry.phase}
            link={entry.link}
          />
        ))}
      </div>
    )
  }
  if (execution.latest) {
    return (
      <div data-bot-item-execution-bar="" className="flex min-w-0 flex-col gap-1">
        <WorkerExecutionRow
          bot={bot}
          chatTitle={chatTitle}
          phase={execution.latest.phase}
          link={execution.latest.link}
        />
      </div>
    )
  }
  return (
    <div data-bot-item-execution-bar="" className="flex min-w-0 flex-col gap-1">
      <ChatFallbackExecutionRow bot={bot} chat={chat} chatTitle={chatTitle} />
    </div>
  )
}

function WorkerExecutionRow({
  bot,
  chatTitle,
  phase,
  link
}: {
  bot: Bot
  chatTitle: string
  phase: Exclude<BotItemExecutionPhase, 'none'>
  link: BotItemDispatchLink
}): React.JSX.Element {
  const t = useTranslate()
  const onLinkOpened = useBotItemLinkOpened()
  const worker = botItemWorkerRow(link)
  const openWorker = botChatTreeWorkerOpen(bot, worker)
  const open =
    openWorker && onLinkOpened
      ? () => {
          openWorker()
          onLinkOpened()
        }
      : openWorker
  const canStop = botChatTreeWorkerRunning(worker) && Boolean(worker.dispatchId)
  const { stopping, stop } = useWorkerStop(worker.dispatchId ?? '', botTarget(bot), worker.title)
  const statusLabel = botItemExecutionStatusLabel(phase, t)
  const actionLabel = t('bots.items.execution.openSession', 'Open session: {{title}}', {
    title: worker.title
  })
  return (
    <HoverCard openDelay={400} closeDelay={100}>
      <div className="flex h-7 min-w-0 items-center rounded-md border border-border bg-background text-xs text-foreground">
        <HoverCardTrigger asChild>
          <button
            type="button"
            data-bot-item-session-jump=""
            aria-label={`${statusLabel} · ${actionLabel}`}
            disabled={!open}
            onClick={open}
            className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 disabled:text-muted-foreground disabled:hover:bg-transparent"
          >
            <span className="flex size-3.5 shrink-0 items-center justify-center">
              <BotItemExecutionStatusIcon phase={phase} />
            </span>
            <span className={cn('shrink-0', botItemExecutionStatusTone(phase))}>{statusLabel}</span>
            <span aria-hidden className="shrink-0 text-muted-foreground">
              ·
            </span>
            <span className="min-w-0 flex-1 truncate text-foreground">{worker.title}</span>
            {link.host ? (
              <span className="max-w-28 shrink-0 truncate text-2xs text-muted-foreground @max-[320px]:hidden">
                {link.host}
              </span>
            ) : null}
            {open ? (
              <ArrowUpRight className="size-3 shrink-0 text-muted-foreground" aria-hidden />
            ) : null}
          </button>
        </HoverCardTrigger>
        {canStop ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={t('bots.activity.stopWorker', 'Stop {{value0}}', {
                  value0: worker.title
                })}
                disabled={stopping}
                onClick={stop}
                className="mr-0.5 flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
              >
                <Square className="size-2.5 fill-current" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t('bots.activity.stop', 'Stop')}</TooltipContent>
          </Tooltip>
        ) : null}
      </div>
      <HoverCardContent side="bottom" align="start" variant="workspace-details">
        <WorkerActivityDetails
          title={worker.title}
          agent={worker.agent}
          progressNote={link.progressNote ?? undefined}
          summary={worker.summary}
          chat={chatTitle}
          workspaceId={worker.worktreeId ?? null}
        />
      </HoverCardContent>
    </HoverCard>
  )
}

function ChatFallbackExecutionRow({
  bot,
  chat,
  chatTitle
}: {
  bot: Bot
  chat: BotItemChatTarget
  chatTitle: string
}): React.JSX.Element {
  const t = useTranslate()
  const onLinkOpened = useBotItemLinkOpened()
  const statusLabel = botItemExecutionStatusLabel('none', t)
  const open = chat.sessionId
    ? () => {
        openBotSession(bot, chat.sessionId!)
        onLinkOpened?.()
      }
    : undefined
  return (
    <div className="flex h-7 min-w-0 items-center rounded-md border border-border bg-background text-xs text-foreground">
      <button
        type="button"
        data-bot-item-session-jump=""
        disabled={!open}
        onClick={open}
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 disabled:text-muted-foreground disabled:hover:bg-transparent"
      >
        <span className="flex size-3.5 shrink-0 items-center justify-center">
          <BotItemExecutionStatusIcon phase="none" />
        </span>
        <span className={cn('shrink-0', botItemExecutionStatusTone('none'))}>{statusLabel}</span>
        <span aria-hidden className="shrink-0 text-muted-foreground">
          ·
        </span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{chatTitle}</span>
        {open ? (
          <ArrowUpRight className="size-3 shrink-0 text-muted-foreground" aria-hidden />
        ) : null}
      </button>
    </div>
  )
}
