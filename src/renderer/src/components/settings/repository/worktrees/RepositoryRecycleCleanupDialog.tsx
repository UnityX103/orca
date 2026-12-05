import { formatBytes } from '../../../../../../shared/text/format-bytes'
import {
  WORKTREE_RECYCLE_ESTIMATE_LIMIT,
  type WorktreePoolView,
  type WorktreePoolSelection
} from '../../../../../../shared/worktree/recycle/worktree-recycle-types'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'

export type RecycleCleanupConfirmation = {
  preview: string
  selected: WorktreePoolSelection[]
  paths: string[]
  estimatedBytes?: number | null
}

export async function estimateRecycleCleanup(
  readPool: (selected: WorktreePoolSelection[]) => Promise<WorktreePoolView>,
  { preview, selected }: RecycleCleanupConfirmation
): Promise<number | null> {
  if (selected.length > WORKTREE_RECYCLE_ESTIMATE_LIMIT) {
    return null
  }
  const view = await readPool(selected)
  const sizes = view.directories.flatMap((row) =>
    row.estimatedBytes === undefined ? [] : [row.estimatedBytes]
  )
  return view.preview === preview && sizes.length === selected.length
    ? sizes.reduce((sum, bytes) => sum + bytes, 0)
    : null
}

export function RepositoryRecycleCleanupDialog({
  confirmation,
  preview,
  busy,
  onCancel,
  onConfirm
}: {
  confirmation: RecycleCleanupConfirmation | undefined
  preview: string
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const bytes = confirmation?.estimatedBytes
  return (
    <Dialog
      open={Boolean(confirmation)}
      onOpenChange={(open) => {
        if (!open && !busy) {
          onCancel()
        }
      }}
    >
      <DialogContent surface="security" scrollable>
        <DialogHeader>
          <DialogTitle>
            {t('components.settings.repository.recycle.delete', 'Delete selected directories?')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'components.settings.repository.recycle.deleteDetail',
              'This removes the selected checkouts and their caches. Their task branches are kept.'
            )}
          </DialogDescription>
        </DialogHeader>
        <p role="status" className="text-settings-detail text-muted-foreground">
          {bytes === undefined
            ? t(
                'components.settings.repository.recycle.estimatePending',
                'Estimating directory size…'
              )
            : bytes === null
              ? t(
                  'components.settings.repository.recycle.estimateUnavailable',
                  'Directory size estimate unavailable.'
                )
              : t(
                  'components.settings.repository.recycle.estimateSize',
                  'Estimated directory size · {{size}}',
                  {
                    size: formatBytes(bytes)
                  }
                )}
        </p>
        <ul className="space-y-1">
          {confirmation?.paths.map((path) => (
            <li key={path} className="break-all font-mono text-xs">
              {path}
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onCancel}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button
            variant="destructive"
            disabled={busy || confirmation?.preview !== preview}
            onClick={onConfirm}
          >
            {t('components.settings.repository.recycle.deleteAction', 'Delete directories')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
