import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate } from '@/i18n/use-translate'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { useAppStore } from '@/store/index'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  worktreeRecycleSettings,
  type WorktreeRecycleAvailability,
  type WorktreeRecycleRuleSource
} from '../../../../../../shared/worktree/recycle/worktree-recycle-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getRepositoryRecycleHost } from '../../../settings/repository/worktrees/repository-recycle-settings'
import {
  openCustomExtensionsRecycleSettings,
  openProjectRecycleSettings,
  projectWorktreeRecycleActions,
  startBackgroundWorkspaceRecycle,
  useIsWorktreeRecycling
} from '../../../settings/repository/worktrees/project-worktree-recycle-actions'

export type RecycleBlockReason = 'host-disabled' | 'missing-rule' | 'project-disabled'

type PendingRecycleTarget = {
  repoId: string
  worktreeId: string
  expectedInstanceId: string
}

function hasInlineRecycleRule(repo: Repo): boolean {
  return (
    repo.worktreeRecycle?.paths !== undefined || Boolean(repo.worktreeRecycle?.ruleScript?.trim())
  )
}

export function useWorktreeContextMenuRecycle(args: {
  menuOpen: boolean
  isMultiContext: boolean
  folderWorkspaceId: string | null
  repo: Repo | null | undefined
  worktree: Worktree
  setMenuOpenState: (open: boolean) => void
}) {
  const { menuOpen, isMultiContext, folderWorkspaceId, repo, worktree, setMenuOpenState } = args
  const t = useTranslate()
  const hostSettingEnabled = useAppStore((s) => s.settings?.nativeWorktreeRecycleEnabled)
  const recycleHost = repo ? getRepositoryRecycleHost(repo) : null
  const eligible =
    !isMultiContext &&
    !folderWorkspaceId &&
    !isWebClientLocation() &&
    Boolean(repo) &&
    !isFolderRepo(repo!) &&
    recycleHost?.kind === 'local' &&
    (worktree.hostId ?? LOCAL_EXECUTION_HOST_ID) === LOCAL_EXECUTION_HOST_ID &&
    !worktree.isMainWorktree &&
    worktree.path !== repo!.path &&
    !worktree.isArchived &&
    !worktree.taskFolderRoot &&
    Boolean(worktree.instanceId)

  const [availability, setAvailability] = useState<WorktreeRecycleAvailability | null>()
  const [resolvedRule, setResolvedRule] = useState<WorktreeRecycleRuleSource | null>()
  const [target, setTarget] = useState<PendingRecycleTarget | null>(null)
  const [dialogRule, setDialogRule] = useState<WorktreeRecycleRuleSource>()
  const [error, setError] = useState('')
  const dialogActiveRef = useRef(false)
  const busy = useIsWorktreeRecycling(worktree.id)

  useEffect(() => {
    if (
      !menuOpen ||
      !eligible ||
      !repo ||
      typeof window === 'undefined' ||
      !window.api?.worktrees?.recycleAvailability ||
      !window.api?.worktrees?.recycleRule
    ) {
      return
    }
    let live = true
    const actions = projectWorktreeRecycleActions(repo.id)
    void Promise.all([
      actions.readAvailability().catch(() => null),
      actions.readRule().catch(() => null)
    ]).then(([nextAvailability, nextRule]) => {
      if (!live) {
        return
      }
      setAvailability(nextAvailability)
      setResolvedRule(nextRule)
    })
    return () => {
      live = false
    }
  }, [eligible, menuOpen, repo])

  const persisted = repo ? worktreeRecycleSettings(repo.worktreeRecycle) : null
  const hostEnabled =
    availability !== undefined ? availability?.hostGate === 'enabled' : hostSettingEnabled !== false
  const projectEnabled =
    availability !== undefined && availability !== null
      ? availability.projectEnabled && availability.idleLimit > 0
      : Boolean(persisted?.enabled && persisted.idleLimit > 0)
  const hasRule =
    resolvedRule !== undefined ? resolvedRule !== null : Boolean(repo && hasInlineRecycleRule(repo))

  const blockReason: RecycleBlockReason | null = !eligible
    ? null
    : !hostEnabled
      ? 'host-disabled'
      : !hasRule
        ? 'missing-rule'
        : !projectEnabled
          ? 'project-disabled'
          : null

  const promptConfigureRecycle = useCallback(
    (reason: RecycleBlockReason) => {
      if (!repo) {
        return
      }
      const openSettingsLabel = t(
        'components.settings.repository.recycle.openSettings',
        'Configure'
      )
      if (reason === 'host-disabled') {
        toast.warning(
          t(
            'components.settings.repository.recycle.promptEnableHostTitle',
            'Workspace recycling is disabled on this computer'
          ),
          {
            description: t(
              'settings.customExtensions.recycle.enableFirst',
              'Enable recycling for this computer in Custom Extensions to edit the project.'
            ),
            action: {
              label: openSettingsLabel,
              onClick: () => openCustomExtensionsRecycleSettings()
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
            description: t(
              'components.settings.repository.recycle.promptConfigureRuleDescription',
              'Add a recycle script or declared paths for this project before recycling workspaces.'
            ),
            action: {
              label: openSettingsLabel,
              onClick: () => openProjectRecycleSettings(repo.id, LOCAL_EXECUTION_HOST_ID)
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
          description: t(
            'components.settings.repository.recycle.promptEnableProjectDescription',
            'Enable "Reuse idle worktrees" and keep the idle limit above 0 in project settings.'
          ),
          action: {
            label: openSettingsLabel,
            onClick: () => openProjectRecycleSettings(repo.id, LOCAL_EXECUTION_HOST_ID)
          }
        }
      )
    },
    [repo, t]
  )

  const handleRecycleSelect = useCallback(() => {
    if (!eligible || !repo || !worktree.instanceId) {
      return
    }
    setMenuOpenState(false)
    if (blockReason) {
      promptConfigureRecycle(blockReason)
      return
    }
    const pendingTarget: PendingRecycleTarget = {
      repoId: repo.id,
      worktreeId: worktree.id,
      expectedInstanceId: worktree.instanceId
    }
    const actions = projectWorktreeRecycleActions(repo.id)
    void Promise.all([actions.readAvailability(), actions.readRule()])
      .then(([freshAvailability, freshRule]) => {
        if (freshAvailability.hostGate !== 'enabled') {
          promptConfigureRecycle('host-disabled')
          return
        }
        if (!freshRule) {
          promptConfigureRecycle('missing-rule')
          return
        }
        if (!freshAvailability.projectEnabled || freshAvailability.idleLimit <= 0) {
          promptConfigureRecycle('project-disabled')
          return
        }
        // Only prompt for review when an unapproved shared orca.yaml script needs explicit trust.
        if (
          freshRule.source === 'yaml' &&
          repo.worktreeRecycleApprovedRuleHash !== freshRule.hash
        ) {
          setError('')
          setDialogRule(freshRule)
          dialogActiveRef.current = true
          setTarget(pendingTarget)
          return
        }
        startBackgroundWorkspaceRecycle({
          repoId: pendingTarget.repoId,
          hostId: LOCAL_EXECUTION_HOST_ID,
          target: {
            worktreeId: pendingTarget.worktreeId,
            expectedInstanceId: pendingTarget.expectedInstanceId
          },
          rule: freshRule,
          workspaceLabel: resolveWorktreeDisplayName(worktree)
        })
      })
      .catch((failure: unknown) => {
        toast.error(t('components.settings.repository.recycle.action', 'Recycle workspace'), {
          description: failure instanceof Error ? failure.message : String(failure)
        })
      })
  }, [blockReason, eligible, promptConfigureRecycle, repo, setMenuOpenState, t, worktree])

  const handleRecycleCancel = useCallback(() => {
    dialogActiveRef.current = false
    setTarget(null)
    setError('')
  }, [])

  const handleRecycleConfirm = useCallback(() => {
    if (!target || !dialogRule || busy) {
      return
    }
    const confirmedTarget = target
    const confirmedRule = dialogRule
    dialogActiveRef.current = false
    setTarget(null)
    setError('')
    startBackgroundWorkspaceRecycle({
      repoId: confirmedTarget.repoId,
      hostId: LOCAL_EXECUTION_HOST_ID,
      target: {
        worktreeId: confirmedTarget.worktreeId,
        expectedInstanceId: confirmedTarget.expectedInstanceId
      },
      rule: confirmedRule,
      workspaceLabel: resolveWorktreeDisplayName(worktree)
    })
  }, [busy, dialogRule, target, worktree])

  return {
    showRecycleMenuItem: eligible,
    recycleBlockReason: blockReason,
    recycleDialogOpen: target !== null,
    recycleDialogActiveRef: dialogActiveRef,
    recycleDialogRule: dialogRule,
    recycleBusy: busy,
    recycleError: error,
    handleRecycleSelect,
    handleRecycleCancel,
    handleRecycleConfirm
  }
}
