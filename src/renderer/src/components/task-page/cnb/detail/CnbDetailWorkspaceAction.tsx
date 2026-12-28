import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { ArrowRight, ChevronDown, ExternalLink, FolderGit2, Plus } from 'lucide-react'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { CnbTaskKind, CnbTaskRow } from '../../../../../../shared/cnb/cnb-tasks'
import type { Worktree } from '../../../../../../shared/worktree/types'

export function CnbDetailWorkspaceAction({
  row,
  kind,
  attachedWorkspace,
  onStartWorkspace,
  onUseNewWorkspace,
  onReuseWorkspace
}: {
  row: CnbTaskRow
  kind: CnbTaskKind
  attachedWorkspace?: Worktree | null
  onStartWorkspace: (row: CnbTaskRow) => void
  onUseNewWorkspace?: (row: CnbTaskRow) => void
  onReuseWorkspace?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const isPull = kind === 'pull-requests'

  if (!attachedWorkspace) {
    return (
      <Button type="button" size="sm" onClick={() => onStartWorkspace(row)}>
        {t('cnb.tasks.startWorkspaceShort', 'Start workspace')}
        <ArrowRight className="size-3.5" aria-hidden />
      </Button>
    )
  }

  return (
    <DropdownMenu modal={false}>
      <ButtonGroup>
        <Button
          type="button"
          size="sm"
          onClick={() => onStartWorkspace(row)}
          aria-label={
            isPull
              ? t('cnb.tasks.resumeWorkspacePull', 'Resume workspace attached to pull request')
              : t('cnb.tasks.openWorkspaceIssue', 'Open workspace attached to issue')
          }
        >
          {isPull
            ? t('cnb.tasks.resumeWorkspace', 'Resume workspace')
            : t('cnb.tasks.openWorkspace', 'Open workspace')}
          <ArrowRight className="size-3.5" aria-hidden />
        </Button>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="icon-sm"
            aria-label={t('cnb.tasks.moreWorkspaceActions', 'More workspace actions')}
          >
            <ChevronDown className="size-3.5" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
      </ButtonGroup>
      <DropdownMenuContent align="end">
        {onUseNewWorkspace ? (
          <DropdownMenuItem onSelect={() => onUseNewWorkspace(row)}>
            <Plus className="size-4" aria-hidden />
            {t('cnb.tasks.startNewWorkspace', 'Start new workspace')}
          </DropdownMenuItem>
        ) : null}
        {onReuseWorkspace ? (
          <DropdownMenuItem onSelect={onReuseWorkspace}>
            <FolderGit2 className="size-4" aria-hidden />
            {t('cnb.tasks.reuseWorkspace', 'Reuse workspace')}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={() => openAppHttpLink(row.url)}>
          <ExternalLink className="size-4" aria-hidden />
          {t('cnb.tasks.openInBrowser', 'Open in browser')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
