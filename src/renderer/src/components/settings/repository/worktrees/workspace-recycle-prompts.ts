import { toast } from 'sonner'
import type { Translate } from '@/i18n/use-translate'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { RepositoryRecycleHost } from './repository-recycle-settings'
import {
  openCustomExtensionsRecycleSettings,
  openProjectRecycleSettings
} from './project-worktree-recycle-actions'

export type RecycleBlockReason = 'host-disabled' | 'missing-rule' | 'project-disabled'

export function getRecycleBlockHint(t: Translate, reason: RecycleBlockReason): string {
  return reason === 'missing-rule'
    ? t(
        'components.settings.repository.recycle.contextMenuMissingRuleHint',
        'No recycle script configured — click to configure'
      )
    : reason === 'host-disabled'
      ? t(
          'components.settings.repository.recycle.contextMenuHostDisabledHint',
          'Recycling is off on this computer — click to enable'
        )
      : t(
          'components.settings.repository.recycle.contextMenuProjectDisabledHint',
          'Recycling is off for this project — click to enable'
        )
}

export function promptConfigureWorkspaceRecycle(args: {
  t: Translate
  repo: Repo
  recycleHost: RepositoryRecycleHost
  reason: RecycleBlockReason
}): void {
  const { t, repo, recycleHost, reason } = args
  const isRemote = recycleHost.kind === 'runtime'
  const openSettingsLabel = t('components.settings.repository.recycle.openSettings', 'Configure')
  const remoteReadOnlyNote = isRemote
    ? t(
        'settings.customExtensions.recycle.readOnly',
        'To change these project settings, open Orca on the execution host.'
      )
    : null
  if (reason === 'host-disabled') {
    toast.warning(
      t(
        'components.settings.repository.recycle.promptEnableHostTitle',
        'Workspace recycling is disabled on this computer'
      ),
      {
        description:
          remoteReadOnlyNote ??
          t(
            'settings.customExtensions.recycle.enableFirst',
            'Enable recycling for this computer in Custom Extensions to edit the project.'
          ),
        action: {
          label: openSettingsLabel,
          onClick: () =>
            isRemote
              ? openProjectRecycleSettings(repo.id, recycleHost.id)
              : openCustomExtensionsRecycleSettings()
        }
      }
    )
    return
  }
  if (reason === 'missing-rule') {
    toast.warning(
      t(
        'components.settings.repository.recycle.promptConfigureRuleTitle',
        'Configure a recycle script first'
      ),
      {
        description:
          remoteReadOnlyNote ??
          t(
            'components.settings.repository.recycle.promptConfigureRuleDescription',
            'Add a recycle script or declared paths for this project before recycling workspaces.'
          ),
        action: {
          label: openSettingsLabel,
          onClick: () => openProjectRecycleSettings(repo.id, recycleHost.id)
        }
      }
    )
    return
  }
  toast.warning(
    t(
      'components.settings.repository.recycle.promptEnableProjectTitle',
      'Enable workspace recycling for this project'
    ),
    {
      description:
        remoteReadOnlyNote ??
        t(
          'components.settings.repository.recycle.promptEnableProjectDescription',
          'Enable "Reuse idle worktrees" and keep the idle limit above 0 in project settings.'
        ),
      action: {
        label: openSettingsLabel,
        onClick: () => openProjectRecycleSettings(repo.id, recycleHost.id)
      }
    }
  )
}
