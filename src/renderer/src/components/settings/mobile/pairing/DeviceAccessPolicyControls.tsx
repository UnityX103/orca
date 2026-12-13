import { Shield } from 'lucide-react'
import type { DeviceAccessPolicy } from '../../../../../../shared/remote-runtime/pairing/device-access-policy'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Badge } from '../../../ui/badge'
import { Checkbox } from '../../../ui/checkbox'

export function DeviceAccessPolicyBadge({
  policy
}: {
  policy?: DeviceAccessPolicy
}): React.JSX.Element | null {
  const t = useTranslate()
  const tags: string[] = []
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
      <div className="mt-0.5 text-[11px] opacity-80">{desc}</div>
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
