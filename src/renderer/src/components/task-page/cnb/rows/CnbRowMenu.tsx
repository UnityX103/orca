import { useTranslate } from '@/i18n/use-translate'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { ArrowRight, ChevronDown, Copy, EllipsisVertical, ExternalLink, Plus } from 'lucide-react'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { toast } from 'sonner'
import type { CnbTaskKind, CnbTaskRow } from '../../../../../../shared/cnb/cnb-tasks'
import type { Worktree } from '../../../../../../shared/worktree/types'

/** Row-end workspace CTA and overflow menu, mirroring GitHub's PR/issue row actions. */
export function CnbRowMenu({
  row,
  kind,
  attachedWorkspace,
  onStartWorkspace,
  onUseNewWorkspace
}: {
  row: CnbTaskRow
  kind: CnbTaskKind
  attachedWorkspace: Worktree | null
  onStartWorkspace: (row: CnbTaskRow) => void
  onUseNewWorkspace: (row: CnbTaskRow) => void
}): React.JSX.Element {
  const t = useTranslate()
  const isPull = kind === 'pull-requests'

  const copyLink = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(row.url)
      toast.success(t('cnb.tasks.linkCopied', 'Link copied'))
    } catch {
      toast.error(t('cnb.tasks.copyFailed', 'Could not copy link'))
    }
  }

  const menuItems = (
    <>
      {attachedWorkspace ? (
        <>
          <DropdownMenuItem onSelect={() => onUseNewWorkspace(row)}>
            <Plus className="size-4" aria-hidden />
            {t('cnb.tasks.startNewWorkspace', 'Start new workspace')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      ) : null}
      <DropdownMenuItem onSelect={() => openAppHttpLink(row.url)}>
        <ExternalLink className="size-4" aria-hidden />
        {t('cnb.tasks.openInBrowser', 'Open in browser')}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => void copyLink()}>
        <Copy className="size-4" aria-hidden />
        {t('cnb.tasks.copyLink', 'Copy link')}
      </DropdownMenuItem>
    </>
  )

  if (isPull) {
    return (
      <DropdownMenu modal={false}>
        <ButtonGroup>
          <Button
            type="button"
            variant={attachedWorkspace ? 'default' : 'outline'}
            size="xs"
            onClick={(event) => {
              event.stopPropagation()
              onStartWorkspace(row)
            }}
            onKeyDown={(event) => event.stopPropagation()}
            className="min-w-[72px]"
            aria-label={
              attachedWorkspace
                ? t('cnb.tasks.resumeWorkspacePull', 'Resume workspace attached to pull request')
                : t('cnb.tasks.startWorkspace', 'Start workspace from #{{number}}', {
                    number: row.number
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
                number: row.number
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
          {menuItems}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  return (
    <div className="flex items-center justify-end gap-1">
      <Button
        type="button"
        variant={attachedWorkspace ? 'default' : 'outline'}
        size="xs"
        onClick={(event) => {
          event.stopPropagation()
          onStartWorkspace(row)
        }}
        onKeyDown={(event) => event.stopPropagation()}
        className="min-w-[72px]"
        aria-label={
          attachedWorkspace
            ? t('cnb.tasks.openWorkspaceIssue', 'Open workspace attached to issue')
            : t('cnb.tasks.startWorkspace', 'Start workspace from #{{number}}', {
                number: row.number
              })
        }
      >
        {attachedWorkspace ? t('cnb.tasks.openShort', 'Open') : t('cnb.tasks.startShort', 'Start')}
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
              number: row.number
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
          {menuItems}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
