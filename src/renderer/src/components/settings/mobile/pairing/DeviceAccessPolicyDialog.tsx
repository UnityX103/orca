import { useEffect, useMemo, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { Bot } from '../../../../../../shared/bot-types'
import type { DeviceAccessPolicy } from '../../../../../../shared/remote-runtime/pairing/device-access-policy'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { ownBotHost } from '@/lib/bot-hosts'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStoreKey } from '@/store/use-app-store-keys'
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
  DeviceExcludeRemoteHostsSection,
  DeviceInheritedPolicyNotice,
  DeviceNotificationPolicySection,
  PolicyCheckList,
  PolicyModeCard,
  togglePolicyId
} from './DeviceAccessPolicyControls'
import {
  resetDeviceAccessPolicyOverride,
  saveDeviceAccessPolicy,
  type DeviceNotificationMode,
  type DeviceVisibilityMode
} from './device-access-policy-save'

export { DeviceAccessPolicyBadge }

type BotOption = { id: string; name: string; folderWorkspaceId: string }
type WorkspaceOption = { id: string; label: string }

type DeviceAccessPolicyDialogProps = {
  open: boolean
  deviceId: string
  deviceName: string
  initialPolicy?: DeviceAccessPolicy
  inheritedPolicy?: DeviceAccessPolicy
  effectivePolicy?: DeviceAccessPolicy
  showNotificationSection?: boolean
  initialBots?: readonly BotOption[]
  onOpenChange: (open: boolean) => void
  onSaved?: (policy: DeviceAccessPolicy | undefined) => void
}

export function DeviceAccessPolicyDialog({
  open,
  deviceId,
  deviceName,
  initialPolicy,
  inheritedPolicy,
  effectivePolicy,
  showNotificationSection = true,
  initialBots,
  onOpenChange,
  onSaved
}: DeviceAccessPolicyDialogProps): React.JSX.Element {
  const t = useTranslate()
  const activePolicy = effectivePolicy ?? initialPolicy
  const [visibilityMode, setVisibilityMode] = useState<DeviceVisibilityMode>('all')
  const [allowedBotIds, setAllowedBotIds] = useState<string[]>([])
  const [excludeRemoteHosts, setExcludeRemoteHosts] = useState(false)
  const [notificationMode, setNotificationMode] = useState<DeviceNotificationMode>('all')
  const [notifBotIds, setNotifBotIds] = useState<string[]>([])
  const [notifWorktreeIds, setNotifWorktreeIds] = useState<string[]>([])
  const [bots, setBots] = useState<BotOption[]>(() => (initialBots ? [...initialBots] : []))
  const [loadingBots, setLoadingBots] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const repos = useAppStoreKey('repos')
  const worktreesByRepo = useAppStoreKey('worktreesByRepo')
  const folderWorkspaces = useAppStoreKey('folderWorkspaces')

  useEffect(() => {
    if (!open) {
      return
    }
    setVisibilityMode(activePolicy?.visibility?.mode === 'restricted' ? 'restricted' : 'all')
    setAllowedBotIds(
      activePolicy?.visibility?.mode === 'restricted'
        ? [...activePolicy.visibility.allowedBotIds]
        : []
    )
    setExcludeRemoteHosts(activePolicy?.excludeRemoteHosts === true)
    const notif = activePolicy?.notifications
    setNotificationMode(notif?.mode ?? 'all')
    setNotifBotIds(notif && notif.mode !== 'all' ? [...notif.botIds] : [])
    setNotifWorktreeIds(notif && notif.mode !== 'all' ? [...(notif.worktreeIds ?? [])] : [])
    setError(null)
    if (initialBots) {
      setBots([...initialBots])
      setLoadingBots(false)
      return
    }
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
  }, [open, activePolicy, initialBots])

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

  const reportSaveError = (reason: 'unavailable' | 'error'): void => {
    setError(
      reason === 'unavailable'
        ? t(
            'auto.components.settings.DeviceAccessPolicy.saveFailedUnavailable',
            'Failed to save. The device may have been revoked or is not ready.'
          )
        : t(
            'auto.components.settings.DeviceAccessPolicy.saveError',
            'An error occurred while saving the device policy. Please try again.'
          )
    )
  }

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
    setError(null)
    const result = await saveDeviceAccessPolicy({
      api,
      deviceId,
      visibilityMode,
      allowedBotIds,
      excludeRemoteHosts,
      showNotificationSection,
      notificationMode,
      notifBotIds,
      notifWorktreeIds,
      inheritedPolicy,
      onSavingChange: setSaving
    })
    if (!result.ok) {
      reportSaveError(result.reason)
      return
    }
    onSaved?.(result.policy)
    onOpenChange(false)
  }

  const handleResetToInherited = async (): Promise<void> => {
    const api = window.api.mobile.setDeviceAccessPolicy
    if (!api) {
      return
    }
    setError(null)
    const result = await resetDeviceAccessPolicyOverride({
      api,
      deviceId,
      onSavingChange: setSaving
    })
    if (!result.ok) {
      reportSaveError(result.reason)
      return
    }
    onSaved?.(inheritedPolicy)
    onOpenChange(false)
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
          {inheritedPolicy ? (
            <DeviceInheritedPolicyNotice
              hasOwnOverride={initialPolicy !== undefined}
              saving={saving}
              onResetToInherited={() => void handleResetToInherited()}
            />
          ) : null}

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
                  <p className="mt-2 text-2xs text-status-warning-text">
                    {t(
                      'auto.components.settings.DeviceAccessPolicy.noBotsSelectedWarning',
                      'With no bots selected, this device will not see any bots or workspaces.'
                    )}
                  </p>
                ) : null}
              </div>
            ) : null}
          </section>

          <DeviceExcludeRemoteHostsSection
            checked={excludeRemoteHosts}
            onCheckedChange={setExcludeRemoteHosts}
          />

          {showNotificationSection ? (
            <DeviceNotificationPolicySection
              visibilityMode={visibilityMode}
              notificationMode={notificationMode}
              notificationBotItems={notificationBotItems}
              notifBotIds={notifBotIds}
              workspaceOptions={workspaceOptions}
              notifWorktreeIds={notifWorktreeIds}
              onModeChange={setNotificationMode}
              onToggleBot={(id) => setNotifBotIds((prev) => togglePolicyId(prev, id))}
              onToggleWorktree={(id) => setNotifWorktreeIds((prev) => togglePolicyId(prev, id))}
            />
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
