import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  ArrowRight,
  ChevronDown,
  EllipsisVertical,
  ExternalLink,
  FolderKanban,
  Plus
} from 'lucide-react'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { formatUiRelativeTimeFromDate } from '@/i18n/relative-time-format'
import { getWorktreeAttachmentLabel } from '@/lib/workspace/display/worktree-attachment-label'
import type { CnbMissionResource } from '../../../../../../shared/cnb/cnb-tasks'
import type { Worktree } from '../../../../../../shared/worktree/types'

export function CnbMissionResourceRow({
  resource,
  attachedWorkspace,
  canStartWorkspace,
  onOpenResource,
  onStartWorkspace,
  onUseNewWorkspace
}: {
  resource: CnbMissionResource
  attachedWorkspace: Worktree | null
  canStartWorkspace: boolean
  onOpenResource: (resource: CnbMissionResource) => void
  onStartWorkspace?: (resource: CnbMissionResource) => void
  onUseNewWorkspace?: (resource: CnbMissionResource) => void
}): React.JSX.Element {
  const t = useTranslate()
  const isPull = resource.kind === 'pull-request'
  const attachedWorkspaceLabel = attachedWorkspace
    ? getWorktreeAttachmentLabel(attachedWorkspace)
    : null
  const showWorkspaceAction = Boolean(onStartWorkspace && (attachedWorkspace || canStartWorkspace))
  const showNewWorkspaceMenuItem = Boolean(
    attachedWorkspace && canStartWorkspace && onUseNewWorkspace
  )

  return (
    <li>
      <div
        role="button"
        tabIndex={0}
        onClick={() => onOpenResource(resource)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) {
            return
          }
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onOpenResource(resource)
          }
        }}
        className="flex min-h-12 cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-accent"
      >
        <span className="w-14 shrink-0 font-mono text-[11px] text-muted-foreground">
          {resource.kind === 'issue' ? '#' : '!'}
          {resource.number}
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className="truncate text-[13px] font-medium text-foreground"
              title={resource.title}
            >
              {resource.title}
            </span>
            <span className="shrink-0 rounded-full border border-border/50 bg-muted/40 px-1.5 text-[10px] text-muted-foreground">
              {resource.repoSlug}
            </span>
          </div>
          {resource.author ||
          attachedWorkspaceLabel ||
          resource.priority ||
          resource.labels.length > 0 ? (
            <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
              {resource.author ? <span className="shrink-0">{resource.author}</span> : null}
              {attachedWorkspaceLabel ? (
                <span className="inline-flex min-w-0 items-center gap-1">
                  <FolderKanban className="size-3 shrink-0" aria-hidden />
                  <span className="truncate">{attachedWorkspaceLabel}</span>
                </span>
              ) : null}
              {resource.priority ? (
                <span className="shrink-0 rounded border border-border/50 px-1 text-[10px]">
                  {resource.priority}
                </span>
              ) : null}
              {resource.labels.slice(0, 2).map((label) => (
                <span
                  key={label.name}
                  className="shrink-0 rounded-full border border-border/40 bg-muted/30 px-1.5 text-[10px]"
                >
                  {label.name}
                </span>
              ))}
            </div>
          ) : null}
        </div>

        <span className="shrink-0 text-[11px] text-muted-foreground">
          {resource.updatedAt ? formatUiRelativeTimeFromDate(resource.updatedAt) : ''}
        </span>

        {showWorkspaceAction && isPull ? (
          <DropdownMenu modal={false}>
            <ButtonGroup>
              <Button
                type="button"
                variant={attachedWorkspace ? 'default' : 'outline'}
                size="xs"
                onClick={(event) => {
                  event.stopPropagation()
                  onStartWorkspace?.(resource)
                }}
                onKeyDown={(event) => event.stopPropagation()}
                className="min-w-[72px]"
                aria-label={
                  attachedWorkspace
                    ? t(
                        'cnb.tasks.resumeWorkspacePull',
                        'Resume workspace attached to pull request'
                      )
                    : t('cnb.tasks.startWorkspace', 'Start workspace from #{{number}}', {
                        number: resource.number
                      })
                }
              >
                {attachedWorkspace
                  ? t('cnb.tasks.resumeShort', 'Resume')
                  : t('cnb.tasks.startShort', 'Start')}
                <ArrowRight className="size-3" aria-hidden />
              </Button>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant={attachedWorkspace ? 'default' : 'outline'}
                  size="icon-xs"
                  onClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => event.stopPropagation()}
                  aria-label={t('cnb.tasks.moreActions', 'More actions for #{{number}}', {
                    number: resource.number
                  })}
                >
                  <ChevronDown className="size-3" aria-hidden />
                </Button>
              </DropdownMenuTrigger>
            </ButtonGroup>
            <DropdownMenuContent
              align="end"
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
            >
              {showNewWorkspaceMenuItem ? (
                <DropdownMenuItem onSelect={() => onUseNewWorkspace?.(resource)}>
                  <Plus className="size-4" aria-hidden />
                  {t('cnb.tasks.startNewWorkspace', 'Start new workspace')}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem onSelect={() => openAppHttpLink(resource.url)}>
                <ExternalLink className="size-4" aria-hidden />
                {t('cnb.tasks.openInBrowser', 'Open in browser')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : showWorkspaceAction ? (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant={attachedWorkspace ? 'default' : 'outline'}
              size="xs"
              onClick={(event) => {
                event.stopPropagation()
                onStartWorkspace?.(resource)
              }}
              onKeyDown={(event) => event.stopPropagation()}
              className="min-w-[72px]"
              aria-label={
                attachedWorkspace
                  ? t('cnb.tasks.openWorkspaceIssue', 'Open workspace attached to issue')
                  : t('cnb.tasks.startWorkspace', 'Start workspace from #{{number}}', {
                      number: resource.number
                    })
              }
            >
              {attachedWorkspace
                ? t('cnb.tasks.openShort', 'Open')
                : t('cnb.tasks.startShort', 'Start')}
              <ArrowRight className="size-3" aria-hidden />
            </Button>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  onClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => event.stopPropagation()}
                  aria-label={t('cnb.tasks.moreActions', 'More actions for #{{number}}', {
                    number: resource.number
                  })}
                >
                  <EllipsisVertical className="size-3.5" aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                onClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => event.stopPropagation()}
              >
                {showNewWorkspaceMenuItem ? (
                  <DropdownMenuItem onSelect={() => onUseNewWorkspace?.(resource)}>
                    <Plus className="size-4" aria-hidden />
                    {t('cnb.tasks.startNewWorkspace', 'Start new workspace')}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem onSelect={() => openAppHttpLink(resource.url)}>
                  <ExternalLink className="size-4" aria-hidden />
                  {t('cnb.tasks.openInBrowser', 'Open in browser')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ) : (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t('cnb.tasks.openInBrowser', 'Open in browser')}
            onClick={(event) => {
              event.stopPropagation()
              openAppHttpLink(resource.url, { event })
            }}
          >
            <ExternalLink className="size-3.5" aria-hidden />
          </Button>
        )}
      </div>
    </li>
  )
}
