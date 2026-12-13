import { useEffect, useMemo, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { Bot } from '../../../../../../shared/bot-types'
import {
  normalizeDeviceAccessPolicy,
  type DeviceAccessPolicy
} from '../../../../../../shared/remote-runtime/pairing/device-access-policy'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { ownBotHost } from '@/lib/bot-hosts'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import {
  DeviceAccessPolicyBadge,
  PolicyCheckList,
  PolicyModeCard,
  togglePolicyId
} from './DeviceAccessPolicyControls'

export { DeviceAccessPolicyBadge }

type VisibilityMode = 'all' | 'restricted'
type NotificationMode = 'all' | 'include' | 'exclude'
type BotOption = { id: string; name: string; folderWorkspaceId: string }
type WorkspaceOption = { id: string; label: string }

type DeviceAccessPolicyDialogProps = {
  open: boolean
  deviceId: string
  deviceName: string
  initialPolicy?: DeviceAccessPolicy
  showNotificationSection?: boolean
  onOpenChange: (open: boolean) => void
  onSaved?: (policy: DeviceAccessPolicy | undefined) => void
}

export function DeviceAccessPolicyDialog({
  open,
  deviceId,
  deviceName,
  initialPolicy,
  showNotificationSection = true,
  onOpenChange,
  onSaved
}: DeviceAccessPolicyDialogProps): React.JSX.Element {
  const t = useTranslate()
  const [visibilityMode, setVisibilityMode] = useState<VisibilityMode>('all')
  const [allowedBotIds, setAllowedBotIds] = useState<string[]>([])
  const [notificationMode, setNotificationMode] = useState<NotificationMode>('all')
  const [notifBotIds, setNotifBotIds] = useState<string[]>([])
  const [notifWorktreeIds, setNotifWorktreeIds] = useState<string[]>([])
  const [bots, setBots] = useState<BotOption[]>([])
  const [loadingBots, setLoadingBots] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const repos = useAppStore((state) => state.repos)
  const worktreesByRepo = useAppStore((state) => state.worktreesByRepo)
  const folderWorkspaces = useAppStore((state) => state.folderWorkspaces)

  useEffect(() => {
    if (!open) {
      return
    }
    setVisibilityMode(initialPolicy?.visibility?.mode === 'restricted' ? 'restricted' : 'all')
    setAllowedBotIds(
      initialPolicy?.visibility?.mode === 'restricted'
        ? [...initialPolicy.visibility.allowedBotIds]
        : []
    )
    const notif = initialPolicy?.notifications
    setNotificationMode(notif?.mode ?? 'all')
    setNotifBotIds(notif && notif.mode !== 'all' ? [...notif.botIds] : [])
    setNotifWorktreeIds(notif && notif.mode !== 'all' ? [...(notif.worktreeIds ?? [])] : [])
    setError(null)
    let active = true
    setLoadingBots(true)
    void callRuntimeRpc<{ bots?: Bot[] }>(ownBotHost().target, 'bots.list', undefined)
      .then((res) => {
        if (!active) {
          return
        }
        const rows = Array.isArray(res?.bots) ? res.bots : []
        setBots(
          rows.map((bot) => ({
            id: bot.id,
            name: bot.name || bot.id,
            folderWorkspaceId: bot.folderWorkspaceId
          }))
        )
      })
      .catch(() => active && setBots([]))
      .finally(() => active && setLoadingBots(false))
    return () => {
      active = false
    }
  }, [open, initialPolicy])

  const botFolderIds = useMemo(() => new Set(bots.map((bot) => bot.folderWorkspaceId)), [bots])

  const workspaceOptions = useMemo<WorkspaceOption[]>(() => {
    const items: WorkspaceOption[] = []
    for (const folder of folderWorkspaces) {
      if (
        botFolderIds.has(folder.id) ||
        (folder.executionHostId && folder.executionHostId !== 'local')
      ) {
        continue
      }
      items.push({ id: folderWorkspaceKey(folder.id), label: folder.name || folder.folderPath })
    }
    const repoNames = new Map(repos.map((repo) => [repo.id, repo.displayName]))
    for (const [repoId, worktrees] of Object.entries(worktreesByRepo)) {
      const repoName = repoNames.get(repoId)
      for (const worktree of worktrees) {
        if (worktree.hostId && worktree.hostId !== 'local') {
          continue
        }
        const label = worktree.displayName || worktree.branch || worktree.path
        items.push({ id: worktree.id, label: repoName ? `${repoName} / ${label}` : label })
      }
    }
    return items
  }, [botFolderIds, folderWorkspaces, repos, worktreesByRepo])

  const botItems = useMemo(() => bots.map((bot) => ({ id: bot.id, label: bot.name })), [bots])

  const notificationBotItems = useMemo(() => {
    if (visibilityMode !== 'restricted') {
      return botItems
    }
    const allowed = new Set(allowedBotIds)
    return botItems.filter((bot) => allowed.has(bot.id))
  }, [allowedBotIds, botItems, visibilityMode])

  const handleSave = async (): Promise<void> => {
    const api = window.api.mobile.setDeviceAccessPolicy
    if (!api) {
      setError(
        t(
          'auto.components.settings.DeviceAccessPolicy.unsupportedClient',
          'This client does not support editing device access policies.'
        )
      )
      return
    }
    setSaving(true)
    setError(null)
    try {
      const nextPolicy = normalizeDeviceAccessPolicy({
        ...(visibilityMode === 'restricted'
          ? { visibility: { mode: 'restricted', allowedBotIds } }
          : {}),
        ...(showNotificationSection && notificationMode !== 'all'
          ? {
              notifications: {
                mode: notificationMode,
                botIds: notifBotIds,
                ...(visibilityMode === 'all' && notifWorktreeIds.length > 0
                  ? { worktreeIds: notifWorktreeIds }
                  : {})
              }
            }
          : {})
      })
      const { updated } = await api({ deviceId, accessPolicy: nextPolicy ?? null })
      if (!updated) {
        setError(
          t(
            'auto.components.settings.DeviceAccessPolicy.saveFailedUnavailable',
            'Failed to save. The device may have been revoked or is not ready.'
          )
        )
        return
      }
      onSaved?.(nextPolicy)
      onOpenChange(false)
    } catch {
      setError(
        t(
          'auto.components.settings.DeviceAccessPolicy.saveError',
          'An error occurred while saving the device policy. Please try again.'
        )
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {t(
              'auto.components.settings.DeviceAccessPolicy.dialogTitle',
              'Device access & notification rules · {{deviceName}}',
              { deviceName }
            )}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.settings.DeviceAccessPolicy.dialogDescription',
              'Saving immediately reconnects the device and refreshes its view. Restrictions are managed on this host only and cannot be removed by restricted devices.'
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="scrollbar-sleek max-h-[60vh] space-y-5 overflow-y-auto py-1 pr-1">
          <section className="space-y-2.5">
            <div className="text-sm font-medium">
              {t('auto.components.settings.DeviceAccessPolicy.visibilityHeading', 'Visibility')}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <PolicyModeCard
                selected={visibilityMode === 'all'}
                title={t('auto.components.settings.DeviceAccessPolicy.fullAccess', 'Full access')}
                desc={t(
                  'auto.components.settings.DeviceAccessPolicy.fullAccessDesc',
                  'See all workspaces, agents, and bots'
                )}
                onClick={() => setVisibilityMode('all')}
              />
              <PolicyModeCard
                selected={visibilityMode === 'restricted'}
                title={t(
                  'auto.components.settings.DeviceAccessPolicy.restrictedAccess',
                  'Selected bots only'
                )}
                desc={t(
                  'auto.components.settings.DeviceAccessPolicy.restrictedAccessDesc',
                  'Show only selected bots and their agents, hiding other workspaces'
                )}
                onClick={() => setVisibilityMode('restricted')}
              />
            </div>

            {visibilityMode === 'restricted' ? (
              <div className="rounded-lg border border-border/60 p-3">
                <div className="mb-2 text-xs font-medium text-muted-foreground">
                  {t(
                    'auto.components.settings.DeviceAccessPolicy.allowedBotsLabel',
                    'Bots this device can view (including their spawned agents and worktrees)'
                  )}
                </div>
                {loadingBots ? (
                  <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
                    <Loader2 className="size-3.5 animate-spin" />
                    {t('auto.components.settings.DeviceAccessPolicy.loadingBots', 'Loading bots…')}
                  </div>
                ) : (
                  <PolicyCheckList
                    items={botItems}
                    selectedIds={allowedBotIds}
                    emptyText={t(
                      'auto.components.settings.DeviceAccessPolicy.noHostBots',
                      'No bots available on this host.'
                    )}
                    maxHeightClass="max-h-40"
                    onToggle={(id) => setAllowedBotIds((prev) => togglePolicyId(prev, id))}
                  />
                )}
                {allowedBotIds.length === 0 && !loadingBots ? (
                  <p className="mt-2 text-[11px] text-status-warning-text">
                    {t(
                      'auto.components.settings.DeviceAccessPolicy.noBotsSelectedWarning',
                      'With no bots selected, this device will not see any bots or workspaces.'
                    )}
                  </p>
                ) : null}
              </div>
            ) : null}
          </section>

          {showNotificationSection ? (
            <section className="space-y-2.5 border-t border-border/60 pt-4">
              <div className="text-sm font-medium">
                {t(
                  'auto.components.settings.DeviceAccessPolicy.notificationsHeading',
                  'Push notification filter'
                )}
              </div>
              <div className="grid grid-cols-3 gap-2">
                <PolicyModeCard
                  selected={notificationMode === 'all'}
                  title={t(
                    'auto.components.settings.DeviceAccessPolicy.notificationsAll',
                    'Receive all'
                  )}
                  desc={t(
                    'auto.components.settings.DeviceAccessPolicy.notificationsAllDesc',
                    'No extra filtering'
                  )}
                  onClick={() => setNotificationMode('all')}
                />
                <PolicyModeCard
                  selected={notificationMode === 'include'}
                  title={t(
                    'auto.components.settings.DeviceAccessPolicy.notificationsInclude',
                    'Only selected'
                  )}
                  desc={t(
                    'auto.components.settings.DeviceAccessPolicy.notificationsIncludeDesc',
                    'Allowlist mode'
                  )}
                  onClick={() => setNotificationMode('include')}
                />
                <PolicyModeCard
                  selected={notificationMode === 'exclude'}
                  title={t(
                    'auto.components.settings.DeviceAccessPolicy.notificationsExclude',
                    'Mute selected'
                  )}
                  desc={t(
                    'auto.components.settings.DeviceAccessPolicy.notificationsExcludeDesc',
                    'Blocklist mode'
                  )}
                  onClick={() => setNotificationMode('exclude')}
                />
              </div>

              {notificationMode !== 'all' ? (
                <div className="space-y-3 rounded-lg border border-border/60 p-3">
                  <div>
                    <div className="mb-1.5 text-xs font-medium text-muted-foreground">
                      {notificationMode === 'include'
                        ? t(
                            'auto.components.settings.DeviceAccessPolicy.includeBotsLabel',
                            'Only receive notifications from these bots'
                          )
                        : t(
                            'auto.components.settings.DeviceAccessPolicy.excludeBotsLabel',
                            'Do not receive notifications from these bots'
                          )}
                    </div>
                    <PolicyCheckList
                      items={notificationBotItems}
                      selectedIds={notifBotIds}
                      emptyText={t(
                        'auto.components.settings.DeviceAccessPolicy.noSelectableBots',
                        'No bots available.'
                      )}
                      maxHeightClass="max-h-32"
                      onToggle={(id) => setNotifBotIds((prev) => togglePolicyId(prev, id))}
                    />
                  </div>

                  {visibilityMode === 'all' && workspaceOptions.length > 0 ? (
                    <div className="border-t border-border/50 pt-2.5">
                      <div className="mb-1.5 text-xs font-medium text-muted-foreground">
                        {notificationMode === 'include'
                          ? t(
                              'auto.components.settings.DeviceAccessPolicy.includeWorkspacesLabel',
                              'Or only receive notifications from these workspaces/worktrees (optional)'
                            )
                          : t(
                              'auto.components.settings.DeviceAccessPolicy.excludeWorkspacesLabel',
                              'Or mute notifications from these workspaces/worktrees (optional)'
                            )}
                      </div>
                      <PolicyCheckList
                        items={workspaceOptions}
                        selectedIds={notifWorktreeIds}
                        emptyText={t(
                          'auto.components.settings.DeviceAccessPolicy.noSelectableWorkspaces',
                          'No workspaces available.'
                        )}
                        maxHeightClass="max-h-32"
                        onToggle={(id) => setNotifWorktreeIds((prev) => togglePolicyId(prev, id))}
                      />
                    </div>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}

          {error ? <p className="text-xs text-destructive">{error}</p> : null}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            {t('auto.components.settings.DeviceAccessPolicy.cancel', 'Cancel')}
          </Button>
          <Button type="button" onClick={() => void handleSave()} disabled={saving}>
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {t('auto.components.settings.DeviceAccessPolicy.saveAndApply', 'Save and apply')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
