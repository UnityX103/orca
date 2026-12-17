import { Info, RotateCcw, Shield } from 'lucide-react'
import type { DeviceAccessPolicy } from '../../../../../../shared/remote-runtime/pairing/device-access-policy'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { Checkbox } from '../../../ui/checkbox'
import { Switch } from '../../../ui/switch'
import type { DeviceNotificationMode, DeviceVisibilityMode } from './device-access-policy-save'

export function DeviceAccessPolicyBadge({
  policy
}: {
  policy?: DeviceAccessPolicy
}): React.JSX.Element | null {
  const t = useTranslate()
  const tags: string[] = []
  if (policy?.excludeRemoteHosts === true) {
    tags.push(
      t(
        'auto.components.settings.DeviceAccessPolicy.badgeExcludeRemoteHosts',
        'Remote hosts excluded'
      )
    )
  }
  if (policy?.visibility?.mode === 'restricted') {
    tags.push(
      t(
        'auto.components.settings.DeviceAccessPolicy.badgeRestrictedBots',
        'Limited to {{count}} bots',
        { count: policy.visibility.allowedBotIds.length }
      )
    )
  }
  if (policy?.notifications?.mode === 'include') {
    const count =
      policy.notifications.botIds.length + (policy.notifications.worktreeIds?.length ?? 0)
    tags.push(
      t(
        'auto.components.settings.DeviceAccessPolicy.badgeIncludeNotifications',
        'Only {{count}} notifications',
        { count }
      )
    )
  } else if (policy?.notifications?.mode === 'exclude') {
    const count =
      policy.notifications.botIds.length + (policy.notifications.worktreeIds?.length ?? 0)
    tags.push(
      t(
        'auto.components.settings.DeviceAccessPolicy.badgeExcludeNotifications',
        'Muted {{count}} notifications',
        { count }
      )
    )
  }
  if (tags.length === 0) {
    return null
  }
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {tags.map((tag) => (
        <Badge key={tag} variant="compactMuted">
          <Shield className="size-2.5" />
          {tag}
        </Badge>
      ))}
    </div>
  )
}

export function PolicyModeCard({
  selected,
  title,
  desc,
  onClick
}: {
  selected: boolean
  title: string
  desc: string
  onClick: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'rounded-lg border px-2.5 py-2 text-left text-xs transition-colors',
        selected
          ? 'border-primary bg-primary/10 text-foreground'
          : 'border-border/70 text-muted-foreground hover:bg-accent/50'
      )}
    >
      <div className="font-medium text-foreground">{title}</div>
      <div className="mt-0.5 text-2xs opacity-80">{desc}</div>
    </button>
  )
}

export function togglePolicyId(list: readonly string[], id: string): string[] {
  return list.includes(id) ? list.filter((item) => item !== id) : [...list, id]
}

export function PolicyCheckList({
  items,
  selectedIds,
  emptyText,
  maxHeightClass,
  onToggle
}: {
  items: readonly { id: string; label: string }[]
  selectedIds: readonly string[]
  emptyText: string
  maxHeightClass: string
  onToggle: (id: string) => void
}): React.JSX.Element {
  if (items.length === 0) {
    return <div className="py-1 text-xs text-muted-foreground">{emptyText}</div>
  }
  return (
    <div className={cn('scrollbar-sleek space-y-1.5 overflow-y-auto', maxHeightClass)}>
      {items.map((item) => (
        <label
          key={item.id}
          className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-xs hover:bg-accent/50"
        >
          <Checkbox
            checked={selectedIds.includes(item.id)}
            onCheckedChange={() => onToggle(item.id)}
          />
          <span className="truncate">{item.label}</span>
        </label>
      ))}
    </div>
  )
}

export function DeviceInheritedPolicyNotice({
  hasOwnOverride,
  saving,
  onResetToInherited
}: {
  hasOwnOverride: boolean
  saving: boolean
  onResetToInherited: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
      <div className="flex min-w-0 items-center gap-2">
        <Info className="size-3.5 shrink-0" />
        <span>
          {hasOwnOverride
            ? t(
                'auto.components.settings.DeviceAccessPolicy.inheritedWithOverrideNotice',
                'Inheriting parent rules with custom overrides on this device.'
              )
            : t(
                'auto.components.settings.DeviceAccessPolicy.inheritedNotice',
                'Inheriting rules from parent device.'
              )}
        </span>
      </div>
      {hasOwnOverride ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={onResetToInherited}
          disabled={saving}
          className="shrink-0"
        >
          <RotateCcw className="size-3" />
          {t('auto.components.settings.DeviceAccessPolicy.resetToInherited', 'Reset to inherited')}
        </Button>
      ) : null}
    </div>
  )
}

export function DeviceExcludeRemoteHostsSection({
  checked,
  onCheckedChange
}: {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <section className="space-y-2.5 border-t border-border/60 pt-4">
      <div className="text-sm font-medium">
        {t('auto.components.settings.DeviceAccessPolicy.remoteHostsHeading', 'Remote hosts')}
      </div>
      <div className="flex items-start justify-between gap-3 rounded-lg border border-border/60 px-3 py-2.5">
        <div className="min-w-0 space-y-0.5">
          <div className="text-xs font-medium text-foreground">
            {t(
              'auto.components.settings.DeviceAccessPolicy.excludeRemoteHostsTitle',
              'Exclude remote hosts'
            )}
          </div>
          <p className="text-2xs leading-relaxed text-muted-foreground">
            {t(
              'auto.components.settings.DeviceAccessPolicy.excludeRemoteHostsDesc',
              'Show only this computer and its own WSL workspaces, hiding relayed remote computers and SSH hosts (including their push notifications and badge counts).'
            )}
          </p>
        </div>
        <Switch
          checked={checked}
          onCheckedChange={onCheckedChange}
          aria-label={t(
            'auto.components.settings.DeviceAccessPolicy.excludeRemoteHostsTitle',
            'Exclude remote hosts'
          )}
          className="mt-0.5 shrink-0"
        />
      </div>
    </section>
  )
}

export function DeviceNotificationPolicySection({
  visibilityMode,
  notificationMode,
  notificationBotItems,
  notifBotIds,
  workspaceOptions,
  notifWorktreeIds,
  onModeChange,
  onToggleBot,
  onToggleWorktree
}: {
  visibilityMode: DeviceVisibilityMode
  notificationMode: DeviceNotificationMode
  notificationBotItems: readonly { id: string; label: string }[]
  notifBotIds: readonly string[]
  workspaceOptions: readonly { id: string; label: string }[]
  notifWorktreeIds: readonly string[]
  onModeChange: (mode: DeviceNotificationMode) => void
  onToggleBot: (id: string) => void
  onToggleWorktree: (id: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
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
          title={t('auto.components.settings.DeviceAccessPolicy.notificationsAll', 'Receive all')}
          desc={t(
            'auto.components.settings.DeviceAccessPolicy.notificationsAllDesc',
            'No extra filtering'
          )}
          onClick={() => onModeChange('all')}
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
          onClick={() => onModeChange('include')}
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
          onClick={() => onModeChange('exclude')}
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
              onToggle={onToggleBot}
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
                onToggle={onToggleWorktree}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
