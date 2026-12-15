import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import type { WorktreeRecycleRuleSource } from '../../../../../../shared/worktree/recycle/worktree-recycle-types'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'

export function RepositoryRecycleConfirmDialog({
  open,
  rule,
  busy,
  error,
  onCancel,
  onConfirm
}: {
  open: boolean
  rule?: WorktreeRecycleRuleSource
  busy: boolean
  error: string
  onCancel: () => void
  onConfirm: () => void
}) {
  const t = useTranslate()
  const label = t('components.settings.repository.recycle.action', 'Recycle workspace')
  return (
    <Dialog
      open={open}
      onOpenChange={(open) => {
        if (!open && !busy) {
          onCancel()
        }
      }}
    >
      <DialogContent surface="security" scrollable>
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>
            {rule?.source === 'paths'
              ? rule.paths.clean.length > 0
                ? t(
                    'settings.customExtensions.recycle.confirmPaths',
                    'Clean the listed paths and keep the selected caches on disk. The current Git branch is preserved.'
                  )
                : t(
                    'settings.customExtensions.recycle.confirmNoCleanPaths',
                    'No local paths are marked for cleanup. Recycling proceeds only if all extra files are covered by the keep paths. The current Git branch is preserved.'
                  )
              : t(
                  'components.settings.repository.recycle.confirm',
                  'Stop running sessions, run the project rule, and clean the listed files in place without copying. The current branch and declared caches stay on disk.'
                )}
          </DialogDescription>
        </DialogHeader>
        {rule?.source === 'yaml' ? (
          <pre className="whitespace-pre-wrap break-all rounded-md border p-3 font-mono text-xs">
            {rule.script}
          </pre>
        ) : null}
        {rule?.source === 'paths' && rule.paths.clean.length > 0 ? (
          <ul className="list-inside list-disc break-all font-mono text-xs">
            {rule.paths.clean.map((path) => (
              <li key={path}>{path}</li>
            ))}
          </ul>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onCancel}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button disabled={busy} onClick={onConfirm}>
            {label}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
