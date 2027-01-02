import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type {
  PrepareEjectAction,
  PrepareEjectActionSelection,
  PrepareEjectApplyResult,
  PrepareEjectPreviewResult,
  PrepareEjectRequest,
  PrepareEjectResult
} from '../../../../../../shared/worktree/recycle/worktree-prepare-eject-types'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { Checkbox } from '../../../ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import { Input } from '../../../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'

type WorkspaceDraft = {
  action: PrepareEjectAction
  commitMessage: string
}

export function PrepareEjectDialog({
  open,
  repoId,
  runPrepareEject,
  onClose,
  onCompleted
}: {
  open: boolean
  repoId: string
  runPrepareEject: (request: PrepareEjectRequest) => Promise<PrepareEjectResult>
  onClose: () => void
  onCompleted: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [loading, setLoading] = useState(false)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<PrepareEjectPreviewResult | null>(null)
  const [result, setResult] = useState<PrepareEjectApplyResult | null>(null)
  const [drafts, setDrafts] = useState<Record<string, WorkspaceDraft>>({})
  const [confirmUnsaved, setConfirmUnsaved] = useState(false)

  useEffect(() => {
    if (!open) {
      return
    }
    let live = true
    setLoading(true)
    setError('')
    setPreview(null)
    setResult(null)
    setConfirmUnsaved(false)
    void runPrepareEject({ mode: 'preview', repoId })
      .then((res) => {
        if (!live || res.mode !== 'preview') {
          return
        }
        setPreview(res)
        const nextDrafts: Record<string, WorkspaceDraft> = {}
        for (const ws of res.workspaces) {
          nextDrafts[ws.worktreeId] = { action: ws.defaultAction, commitMessage: '' }
        }
        setDrafts(nextDrafts)
      })
      .catch((failure: unknown) => {
        if (live) {
          setError(failure instanceof Error ? failure.message : String(failure))
        }
      })
      .finally(() => {
        if (live) {
          setLoading(false)
        }
      })
    return () => {
      live = false
    }
  }, [open, repoId, runPrepareEject])

  const handleCancel = () => {
    if (applying) {
      return
    }
    if (preview && !result) {
      void runPrepareEject({ mode: 'cancel', repoId, planId: preview.planId }).catch(() => {})
    }
    onClose()
  }

  const handleApply = async () => {
    if (!preview) {
      return
    }
    setApplying(true)
    setError('')
    try {
      const selections: PrepareEjectActionSelection[] = preview.workspaces.map((ws) => {
        const draft = drafts[ws.worktreeId] ?? { action: 'keep-offline', commitMessage: '' }
        return {
          worktreeId: ws.worktreeId,
          action: draft.action,
          ...(draft.action === 'commit-and-push' && draft.commitMessage.trim()
            ? { commitMessage: draft.commitMessage.trim() }
            : {}),
          ...(confirmUnsaved ? { confirmUnsavedBuffers: true } : {})
        }
      })
      const applied = await runPrepareEject({
        mode: 'apply',
        repoId,
        planId: preview.planId,
        token: preview.token,
        selections,
        ...(confirmUnsaved ? { confirmedUnsavedBuffers: true } : {})
      })
      if (applied.mode === 'apply') {
        setResult(applied)
        onCompleted()
      }
    } catch (failure: unknown) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setApplying(false)
    }
  }

  const hasUnsaved = Boolean(preview?.workspaces.some((ws) => ws.unsavedWindows.length > 0))

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          handleCancel()
        }
      }}
    >
      <DialogContent surface="security" scrollable className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {t(
              'settings.customExtensions.recycle.prepareEject.title',
              'Leave desk / Prepare eject'
            )}
          </DialogTitle>
          <DialogDescription>
            {t(
              'settings.customExtensions.recycle.prepareEject.description',
              'Review every workspace on this external APFS volume before unmounting. Workspaces default to staying offline safely without deleting work.'
            )}
          </DialogDescription>
        </DialogHeader>
        {loading ? (
          <p className="py-3 text-sm text-muted-foreground">
            {t(
              'settings.customExtensions.recycle.prepareEject.loading',
              'Inspecting volume pools and workspaces…'
            )}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {preview && !result ? (
          <div className="space-y-3">
            <div className="rounded-md border p-3 text-xs space-y-1">
              <div className="font-medium">
                {t('settings.customExtensions.recycle.prepareEject.volumeLabel', 'Target volume')}:{' '}
                <span className="font-mono">{preview.volume.mountPath}</span>
              </div>
              <div className="text-muted-foreground">
                {t(
                  'settings.customExtensions.recycle.prepareEject.poolsSummary',
                  'Pools on volume: {{pools}} · Workspaces: {{workspaces}}',
                  { pools: preview.pools.length, workspaces: preview.workspaces.length }
                )}
              </div>
            </div>
            {preview.warnings.map((warning) => (
              <p
                key={warning}
                role="status"
                className="rounded-md border border-border/70 bg-muted/40 p-2 text-xs text-muted-foreground"
              >
                {warning}
              </p>
            ))}
            {preview.workspaces.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {t(
                  'settings.customExtensions.recycle.prepareEject.noWorkspaces',
                  'No active external workspaces are open on this volume.'
                )}
              </p>
            ) : (
              <div className="space-y-2">
                {preview.workspaces.map((ws) => {
                  const draft = drafts[ws.worktreeId] ?? {
                    action: 'keep-offline' as PrepareEjectAction,
                    commitMessage: ''
                  }
                  return (
                    <div key={ws.worktreeId} className="rounded-md border p-3 space-y-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-medium truncate">
                            {ws.repoDisplayName} / {ws.displayName}
                          </div>
                          <div className="font-mono text-[11px] text-muted-foreground truncate">
                            {ws.branch || 'detached'} · {ws.path}
                          </div>
                        </div>
                        <Select
                          value={draft.action}
                          disabled={applying}
                          onValueChange={(value) =>
                            setDrafts((current) => ({
                              ...current,
                              [ws.worktreeId]: {
                                ...draft,
                                action: value as PrepareEjectAction
                              }
                            }))
                          }
                        >
                          <SelectTrigger size="sm" className="w-44">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="keep-offline">
                              {t(
                                'settings.customExtensions.recycle.prepareEject.actionKeepOffline',
                                'Keep & go offline'
                              )}
                            </SelectItem>
                            <SelectItem value="mark-done-recycle" disabled={!ws.canMarkDoneRecycle}>
                              {t(
                                'settings.customExtensions.recycle.prepareEject.actionMarkDoneRecycle',
                                'Mark done & recycle'
                              )}
                            </SelectItem>
                            <SelectItem value="commit-and-push" disabled={!ws.canCommitAndPush}>
                              {t(
                                'settings.customExtensions.recycle.prepareEject.actionCommitPush',
                                'Commit & push'
                              )}
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <Badge variant="outline">
                          {t(
                            'settings.customExtensions.recycle.prepareEject.stagedCount',
                            'Staged: {{count}}',
                            { count: ws.stagedFiles.length }
                          )}
                        </Badge>
                        <Badge variant="outline">
                          {t(
                            'settings.customExtensions.recycle.prepareEject.unstagedCount',
                            'Unstaged: {{count}}',
                            { count: ws.unstagedFiles.length }
                          )}
                        </Badge>
                        <Badge variant="outline">
                          {t(
                            'settings.customExtensions.recycle.prepareEject.untrackedCount',
                            'Untracked: {{count}}',
                            { count: ws.untrackedFiles.length }
                          )}
                        </Badge>
                      </div>
                      {draft.action === 'commit-and-push' ? (
                        <Input
                          value={draft.commitMessage}
                          disabled={applying}
                          placeholder={t(
                            'settings.customExtensions.recycle.prepareEject.commitMessagePlaceholder',
                            'Commit message for staged changes'
                          )}
                          onChange={(event) =>
                            setDrafts((current) => ({
                              ...current,
                              [ws.worktreeId]: {
                                ...draft,
                                commitMessage: event.currentTarget.value
                              }
                            }))
                          }
                        />
                      ) : null}
                      {ws.blockedReasons.length > 0 ? (
                        <p className="text-[11px] text-muted-foreground">
                          {ws.blockedReasons.join(' ')}
                        </p>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            )}
            {hasUnsaved ? (
              <label className="flex items-center gap-2 text-xs">
                <Checkbox
                  checked={confirmUnsaved}
                  disabled={applying}
                  onCheckedChange={(checked) => setConfirmUnsaved(checked === true)}
                />
                <span>
                  {t(
                    'settings.customExtensions.recycle.prepareEject.confirmUnsaved',
                    'I reviewed unsaved editor buffers and want to continue'
                  )}
                </span>
              </label>
            ) : null}
          </div>
        ) : null}
        {result ? (
          <div className="space-y-2 text-xs">
            <p role="status" className="font-medium">
              {result.volumeUnmounted
                ? result.safeToUnplugWholeDisk
                  ? t(
                      'settings.customExtensions.recycle.prepareEject.safeToUnplug',
                      'Volume unmounted. Safe to unplug this external disk.'
                    )
                  : t(
                      'settings.customExtensions.recycle.prepareEject.volumeOnlyUnmounted',
                      'Current volume unmounted, but other volumes on the same disk remain mounted.'
                    )
                : t(
                    'settings.customExtensions.recycle.prepareEject.unmountBlocked',
                    'Could not unmount the volume. Active subscriptions were restored.'
                  )}
            </p>
            {result.blockers.map((blocker) => (
              <p key={blocker} role="alert" className="text-destructive">
                {blocker}
              </p>
            ))}
            {result.outcomes.map((item) => (
              <div key={item.worktreeId} className="rounded border p-2 font-mono text-[11px]">
                {item.worktreeId}: {item.action} → {item.status}
                {item.reason ? ` (${item.reason})` : ''}
              </div>
            ))}
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" disabled={applying} onClick={handleCancel}>
            {result ? t('common.close', 'Close') : t('common.cancel', 'Cancel')}
          </Button>
          {preview && !result ? (
            <Button
              disabled={applying || loading || preview.callerCwdOnTargetVolume}
              onClick={() => void handleApply()}
            >
              {applying
                ? t('settings.customExtensions.recycle.prepareEject.applying', 'Preparing eject…')
                : t('settings.customExtensions.recycle.prepareEject.apply', 'Prepare & unmount')}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
