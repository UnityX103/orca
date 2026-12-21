import { useEffect, useRef } from 'react'
import { Loader2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { WorktreeRecycleHostOccupancy } from '../../../../../../shared/worktree/recycle/worktree-recycle-occupancy'
import type { RecycleOccupancyBusyAction } from './worktree-recycle-occupancy-dialog-store'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'

export function WorktreeRecycleOccupancyDialog({
  open,
  promptKey,
  workspaceLabel,
  occupancy,
  busyAction,
  error,
  onCancel,
  onRetry,
  onTerminateAndRecycle
}: {
  open: boolean
  promptKey: string
  workspaceLabel?: string
  occupancy: WorktreeRecycleHostOccupancy
  busyAction: RecycleOccupancyBusyAction
  error: string
  onCancel: () => void
  onRetry: () => void
  onTerminateAndRecycle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null)
  const busy = busyAction !== null
  const canAutoTerminate =
    occupancy.canTerminate && Boolean(occupancy.approvalToken) && occupancy.processes.length > 0
  const showTerminateButton = canAutoTerminate || busyAction === 'terminate'
  const processesSignature = occupancy.processes
    .map((entry) => `${entry.pid}:${entry.name}`)
    .join(',')
  const focusResetKey = `${promptKey}|${occupancy.approvalToken ?? ''}|${processesSignature}`

  useEffect(() => {
    if (!open || busy) {
      return
    }
    cancelButtonRef.current?.focus()
  }, [busy, focusResetKey, open])

  const description = showTerminateButton
    ? workspaceLabel
      ? t(
          'components.settings.repository.recycle.occupancyConfirmNamedDescription',
          'The following host processes still have open files or working directories in "{{name}}". Close them to continue recycling?',
          { name: workspaceLabel }
        )
      : t(
          'components.settings.repository.recycle.occupancyConfirmDescription',
          'The following host processes still have open files or working directories in this workspace. Close them to continue recycling?'
        )
    : occupancy.processes.length > 0
      ? t(
          'components.settings.repository.recycle.occupancyManualWithListDescription',
          'These host processes may still be using this workspace and cannot be closed automatically. Close them manually, then retry recycling.'
        )
      : t(
          'components.settings.repository.recycle.occupancyManualDescription',
          'A host process still holds this workspace directory. Close any applications using it, then retry recycling.'
        )

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !busy) {
          onCancel()
        }
      }}
    >
      <DialogContent
        surface="security"
        scrollable
        showCloseButton={!busy}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          cancelButtonRef.current?.focus()
        }}
        onEscapeKeyDown={(event) => {
          if (busy) {
            event.preventDefault()
          }
        }}
        onPointerDownOutside={(event) => {
          if (busy) {
            event.preventDefault()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t(
              'components.settings.repository.recycle.occupancyTitle',
              'Processes are using this workspace'
            )}
          </DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-xs break-all text-muted-foreground">
            {occupancy.path}
          </div>

          {occupancy.processes.length > 0 ? (
            <ul
              aria-label={t(
                'components.settings.repository.recycle.occupancyProcessListLabel',
                'Occupying host processes'
              )}
              className="divide-y divide-border rounded-md border border-border bg-muted/40"
            >
              {occupancy.processes.map((proc) => (
                <li
                  key={`${proc.pid}:${proc.name}`}
                  className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
                >
                  <span className="truncate font-medium text-foreground">{proc.name}</span>
                  <span className="shrink-0 font-mono text-xs text-muted-foreground">
                    {t(
                      'components.settings.repository.recycle.occupancyProcessPid',
                      'PID {{pid}}',
                      {
                        pid: proc.pid
                      }
                    )}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}

          {showTerminateButton ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'components.settings.repository.recycle.occupancyUnsavedWarning',
                'Closing these processes may discard unsaved work inside them.'
              )}
            </p>
          ) : null}

          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button ref={cancelButtonRef} variant="ghost" disabled={busy} onClick={onCancel}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button variant="outline" disabled={busy} onClick={onRetry}>
            {busyAction === 'retry' ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {t('components.settings.repository.recycle.occupancyRetrying', 'Retrying…')}
              </>
            ) : (
              t('components.settings.repository.recycle.occupancyRetry', 'Retry')
            )}
          </Button>
          {showTerminateButton ? (
            <Button variant="destructive" disabled={busy} onClick={onTerminateAndRecycle}>
              {busyAction === 'terminate' ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t(
                    'components.settings.repository.recycle.occupancyClosing',
                    'Closing processes…'
                  )}
                </>
              ) : (
                t(
                  'components.settings.repository.recycle.occupancyCloseAndRecycle',
                  'Close processes & recycle'
                )
              )}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
