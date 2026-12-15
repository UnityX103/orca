import { Recycle } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { WorktreeContextMenuModel } from './use-worktree-context-menu-model'

export function WorktreeContextMenuRecycleItem({ model }: { model: WorktreeContextMenuModel }) {
  const t = useTranslate()
  const { isDeleting, recycleBlockReason, recycleBusy, handleRecycleSelect, showRecycleMenuItem } =
    model
  if (!showRecycleMenuItem) {
    return null
  }
  const label = recycleBusy
    ? t('components.settings.repository.recycle.recycling', 'Recycling…')
    : t('components.settings.repository.recycle.action', 'Recycle workspace')
  if (!recycleBlockReason) {
    return (
      <DropdownMenuItem onSelect={handleRecycleSelect} disabled={isDeleting || recycleBusy}>
        <Recycle className="size-3.5" />
        {label}
      </DropdownMenuItem>
    )
  }
  const hint =
    recycleBlockReason === 'missing-rule'
      ? t(
          'components.settings.repository.recycle.contextMenuMissingRuleHint',
          'No recycle script configured — click to configure'
        )
      : recycleBlockReason === 'host-disabled'
        ? t(
            'components.settings.repository.recycle.contextMenuHostDisabledHint',
            'Recycling is off on this computer — click to enable'
          )
        : t(
            'components.settings.repository.recycle.contextMenuProjectDisabledHint',
            'Recycling is off for this project — click to enable'
          )
  const badge =
    recycleBlockReason === 'missing-rule'
      ? t('components.settings.repository.recycle.contextMenuNoScriptBadge', 'No script')
      : t('components.settings.repository.recycle.contextMenuDisabledBadge', 'Off')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <DropdownMenuItem onSelect={handleRecycleSelect} disabled={isDeleting || recycleBusy}>
          <Recycle className="size-3.5 text-muted-foreground" />
          <span className="text-muted-foreground">{label}</span>
          <span className="ml-auto pl-2 text-xs text-muted-foreground">{badge}</span>
        </DropdownMenuItem>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8} className="max-w-[240px]">
        {hint}
      </TooltipContent>
    </Tooltip>
  )
}
