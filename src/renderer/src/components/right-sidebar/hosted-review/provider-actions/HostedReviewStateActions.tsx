import React from 'react'
import {
  ChevronDown,
  CircleDot,
  GitBranchMinus,
  GitMerge,
  GitPullRequestArrow,
  GitPullRequestClosed,
  LoaderCircle,
  Recycle,
  Trash2
} from 'lucide-react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/hooks/use-latched-open'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { Repo } from '#shared/repository/repo-types'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Worktree } from '#shared/worktree/types'
import {
  getRecycleBlockHint,
  useWorkspaceRecycleAction
} from '../../../settings/repository/worktrees/use-workspace-recycle-action'
import {
  RIGHT_SIDEBAR_PRIMARY_BUTTON_LABEL_CLASS,
  RIGHT_SIDEBAR_SPLIT_ACTION_ROW_CLASS
} from '../../right-sidebar-primary-action-layout'

const LazyRepositoryRecycleConfirmDialog = lazyWithRetry(
  () =>
    import('../../../settings/repository/worktrees/RepositoryRecycleConfirmDialog').then(
      (module) => ({
        default: module.RepositoryRecycleConfirmDialog
      })
    ),
  { reloadKey: 'hosted-review-recycle-confirm-dialog' }
)

/** Only workspaces the Git worktree delete flow owns; main checkouts and folder-project workspaces delete elsewhere. */
export function canDeleteReviewWorkspace(
  worktree: Pick<Worktree, 'isMainWorktree' | 'taskFolderRoot'>,
  repo: Pick<Repo, 'kind'>
): boolean {
  return !worktree.isMainWorktree && (Boolean(worktree.taskFolderRoot) || !isFolderRepo(repo))
}

/** True while any write or its post-write refresh holds the review busy, including across views. */
export function isHostedReviewWriteBusy(s: {
  merging?: boolean
  readying?: boolean
  stateUpdating?: 'open' | 'closed' | null
  writing?: boolean
}): boolean {
  return Boolean(s.merging || s.readying || s.stateUpdating || s.writing)
}

export function HostedReviewActionError({
  message
}: {
  message: string | null
}): React.JSX.Element | null {
  return message ? <div className="text-[10px] text-destructive break-words">{message}</div> : null
}

export function DraftReviewActions({
  shortLabel,
  reviewLabel,
  isGitLab,
  readying,
  stateUpdating,
  writing = false,
  actionError,
  onMarkReadyForReview,
  onCloseReview
}: {
  shortLabel: string
  reviewLabel: string
  isGitLab: boolean
  readying: boolean
  stateUpdating: 'open' | 'closed' | null
  writing?: boolean
  actionError: string | null
  onMarkReadyForReview: () => void
  onCloseReview: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const disabled = isHostedReviewWriteBusy({ readying, stateUpdating, writing })
  const ReadyIcon = isGitLab ? GitMerge : GitPullRequestArrow
  return (
    <div className="space-y-1.5">
      <div className={RIGHT_SIDEBAR_SPLIT_ACTION_ROW_CLASS}>
        <Button
          type="button"
          size="xs"
          className="min-w-0 rounded-r-none px-3 text-[11px] disabled:cursor-not-allowed"
          onClick={onMarkReadyForReview}
          disabled={disabled}
        >
          {readying ? (
            <LoaderCircle className="size-3.5 animate-spin" />
          ) : (
            <ReadyIcon className="size-3.5" />
          )}
          <span className={RIGHT_SIDEBAR_PRIMARY_BUTTON_LABEL_CLASS}>
            {readying
              ? t(
                  'auto.components.right.sidebar.HostedReviewActions.markingReady',
                  'Marking ready...'
                )
              : t(
                  'auto.components.right.sidebar.HostedReviewActions.markReady',
                  'Mark ready for review'
                )}
          </span>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="xs"
              className="shrink-0 rounded-l-none border-l border-primary-foreground/20 px-1.5 disabled:cursor-not-allowed"
              disabled={disabled}
              aria-label={t(
                'auto.components.right.sidebar.HostedReviewActions.draftMoreActions',
                'More {{value0}} actions',
                { value0: reviewLabel }
              )}
            >
              {stateUpdating === 'closed' ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <ChevronDown className="size-3.5" />
              )}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem variant="destructive" disabled={disabled} onSelect={onCloseReview}>
              <GitPullRequestClosed className="size-3.5" />
              {t(
                'auto.components.right.sidebar.HostedReviewActions.closeReview',
                'Close {{review}}',
                { review: shortLabel }
              )}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <HostedReviewActionError message={actionError} />
    </div>
  )
}

export function ClosedReviewActions({
  shortLabel,
  stateUpdating,
  writing = false,
  actionError,
  onReopenReview
}: {
  shortLabel: string
  stateUpdating: 'open' | 'closed' | null
  writing?: boolean
  actionError: string | null
  onReopenReview: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const disabled = isHostedReviewWriteBusy({ stateUpdating, writing })
  return (
    <div className="flex flex-col items-start gap-1.5">
      <Button
        type="button"
        variant="outline"
        size="xs"
        className="cursor-pointer text-[11px] hover:cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        onClick={onReopenReview}
        disabled={disabled}
      >
        {stateUpdating === 'open' ? (
          <LoaderCircle className="size-3.5 animate-spin" />
        ) : (
          <CircleDot className="size-3.5" />
        )}
        {stateUpdating === 'open'
          ? t('auto.components.right.sidebar.HostedReviewActions.6645ac7dd1', 'Reopening...')
          : t('auto.components.right.sidebar.HostedReviewActions.3ce211ece6', 'Reopen {{value0}}', {
              value0: shortLabel
            })}
      </Button>
      <HostedReviewActionError message={actionError} />
    </div>
  )
}

export function MergedReviewActions({
  repo,
  worktree,
  isDeletingWorktree,
  showDeleteSourceBranch,
  deletingSourceBranch,
  actionError,
  onDeleteSourceBranch,
  onDeleteWorktree
}: {
  repo: Repo
  worktree: Worktree
  isDeletingWorktree: boolean
  showDeleteSourceBranch: boolean
  deletingSourceBranch: boolean
  actionError: string | null
  onDeleteSourceBranch: () => void
  onDeleteWorktree: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const recycle = useWorkspaceRecycleAction({ active: true, repo, worktree })
  const hasOpenedRecycleDialog = useLatchedOpen(recycle.recycleDialogOpen)
  const deleteLabel = worktree.isMainWorktree
    ? t('auto.components.sidebar.RemoveFolderDialog.b79b39d865', 'Remove Project')
    : t('auto.components.right.sidebar.HostedReviewActions.e4aca40024', 'Delete Workspace')
  const recycleLabel = recycle.recycleBusy
    ? t('components.settings.repository.recycle.recycling', 'Recycling…')
    : t('components.settings.repository.recycle.action', 'Recycle workspace')
  const recycleButton = recycle.showRecycleAction ? (
    <Button
      type="button"
      variant={recycle.recycleBlockReason ? 'ghost-muted' : 'outline'}
      size="xs"
      onClick={recycle.handleRecycleSelect}
      disabled={isDeletingWorktree || recycle.recycleBusy || deletingSourceBranch}
    >
      {recycle.recycleBusy ? (
        <LoaderCircle className="size-3.5 animate-spin" />
      ) : (
        <Recycle className="size-3.5" />
      )}
      {recycleLabel}
    </Button>
  ) : null
  return (
    <div className="flex flex-col items-start gap-1.5">
      <div className="flex flex-wrap gap-1.5">
        {showDeleteSourceBranch ? (
          <Button
            type="button"
            variant="destructive-chip"
            size="xs"
            disabled={deletingSourceBranch || isDeletingWorktree || recycle.recycleBusy}
            onClick={onDeleteSourceBranch}
          >
            {deletingSourceBranch ? (
              <LoaderCircle className="size-3.5 animate-spin" />
            ) : (
              <GitBranchMinus className="size-3.5" />
            )}
            {deletingSourceBranch
              ? t('auto.components.right.sidebar.HostedReviewActions.eefd50457e', 'Deleting...')
              : t('cnb.review.deleteSourceBranch', 'Delete Source Branch')}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="cursor-pointer border-destructive/30 text-[11px] text-destructive hover:bg-destructive/10 hover:text-destructive focus-visible:ring-destructive/20 disabled:cursor-not-allowed disabled:opacity-50"
          onClick={onDeleteWorktree}
          disabled={isDeletingWorktree || recycle.recycleBusy || deletingSourceBranch}
        >
          {isDeletingWorktree ? (
            <LoaderCircle className="size-3.5 animate-spin" />
          ) : (
            <Trash2 className="size-3.5" />
          )}
          {isDeletingWorktree
            ? t('auto.components.right.sidebar.HostedReviewActions.eefd50457e', 'Deleting...')
            : deleteLabel}
        </Button>
        {recycleButton && recycle.recycleBlockReason ? (
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>{recycleButton}</TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={4} className="max-w-[240px]">
                {getRecycleBlockHint(t, recycle.recycleBlockReason)}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        ) : (
          recycleButton
        )}
      </div>
      <HostedReviewActionError message={actionError} />
      {hasOpenedRecycleDialog ? (
        <React.Suspense fallback={null}>
          <LazyRepositoryRecycleConfirmDialog
            open={recycle.recycleDialogOpen}
            rule={recycle.recycleDialogRule}
            busy={recycle.recycleBusy}
            error={recycle.recycleError}
            onCancel={recycle.handleRecycleCancel}
            onConfirm={recycle.handleRecycleConfirm}
          />
        </React.Suspense>
      ) : null}
    </div>
  )
}
