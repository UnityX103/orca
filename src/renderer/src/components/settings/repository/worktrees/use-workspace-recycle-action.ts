import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate } from '@/i18n/use-translate'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  worktreeRecycleSettings,
  type WorktreeRecycleAvailability,
  type WorktreeRecycleRuleSource
} from '../../../../../../shared/worktree/recycle/worktree-recycle-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getRepositoryRecycleHost } from './repository-recycle-settings'
import {
  projectWorktreeRecycleActions,
  startBackgroundWorkspaceRecycle,
  useIsWorktreeRecycling
} from './project-worktree-recycle-actions'
import {
  promptConfigureWorkspaceRecycle,
  type RecycleBlockReason
} from './workspace-recycle-prompts'

export type { RecycleBlockReason } from './workspace-recycle-prompts'
export { getRecycleBlockHint } from './workspace-recycle-prompts'

type PendingRecycleTarget = {
  repoId: string
  hostId: ExecutionHostId
  environmentId?: string
  worktreeId: string
  expectedInstanceId: string
}

function hasInlineRecycleRule(repo: Repo): boolean {
  return (
    repo.worktreeRecycle?.paths !== undefined || Boolean(repo.worktreeRecycle?.ruleScript?.trim())
  )
}

export function useWorkspaceRecycleAction(args: {
  active: boolean
  disabled?: boolean
  repo: Repo | null | undefined
  worktree: Worktree
  onBeforeAction?: () => void
}) {
  const { active, disabled = false, repo, worktree, onBeforeAction } = args
  const t = useTranslate()
  const hostSettingEnabled = useAppStoreKey('settings', (s) => s?.nativeWorktreeRecycleEnabled)
  const recycleHost = repo ? getRepositoryRecycleHost(repo) : null
  const worktreeHostId = worktree.hostId ?? LOCAL_EXECUTION_HOST_ID
  const environmentId = recycleHost?.kind === 'runtime' ? recycleHost.environmentId : undefined
  const eligible =
    !disabled &&
    !isWebClientLocation() &&
    Boolean(repo) &&
    !isFolderRepo(repo!) &&
    recycleHost !== null &&
    worktreeHostId === recycleHost.id &&
    !worktree.isMainWorktree &&
    worktree.path !== repo!.path &&
    !worktree.isArchived &&
    !worktree.taskFolderRoot &&
    Boolean(worktree.instanceId)

  const probeScopeKey = repo && recycleHost ? `${recycleHost.id}:${repo.id}` : ''
  const [probeState, setProbeState] = useState<{
    scopeKey: string
    availability: WorktreeRecycleAvailability | null | undefined
    resolvedRule: WorktreeRecycleRuleSource | null | undefined
  }>({ scopeKey: '', availability: undefined, resolvedRule: undefined })
  const availability = probeState.scopeKey === probeScopeKey ? probeState.availability : undefined
  const resolvedRule = probeState.scopeKey === probeScopeKey ? probeState.resolvedRule : undefined

  const [target, setTarget] = useState<PendingRecycleTarget | null>(null)
  const [dialogRule, setDialogRule] = useState<WorktreeRecycleRuleSource>()
  const [error, setError] = useState('')
  const dialogActiveRef = useRef(false)
  const busy = useIsWorktreeRecycling(worktree.id)

  useEffect(() => {
    if (!active || !eligible || !repo || typeof window === 'undefined') {
      return
    }
    if (
      !environmentId &&
      (!window.api?.worktrees?.recycleAvailability || !window.api?.worktrees?.recycleRule)
    ) {
      return
    }
    let live = true
    const actions = projectWorktreeRecycleActions(repo.id, environmentId)
    void Promise.all([
      actions.readAvailability().catch(() => null),
      actions.readRule().catch(() => null)
    ]).then(([nextAvailability, nextRule]) => {
      if (!live) {
        return
      }
      setProbeState({
        scopeKey: probeScopeKey,
        availability: nextAvailability,
        resolvedRule: nextRule
      })
    })
    return () => {
      live = false
    }
  }, [active, eligible, environmentId, probeScopeKey, repo])

  const persisted = repo ? worktreeRecycleSettings(repo.worktreeRecycle) : null
  const hostEnabled =
    availability !== undefined
      ? availability?.hostGate === 'enabled'
      : environmentId
        ? true
        : hostSettingEnabled !== false
  const projectEnabled =
    availability !== undefined && availability !== null
      ? availability.projectEnabled && availability.idleLimit > 0
      : Boolean(persisted?.enabled && persisted.idleLimit > 0)
  const hasRule =
    resolvedRule !== undefined
      ? resolvedRule !== null
      : availability?.scriptFallback
        ? availability.scriptFallback === 'local' || availability.scriptFallback === 'yaml'
        : environmentId
          ? Boolean(repo && (repo.worktreeRecycle?.paths !== undefined || persisted?.enabled))
          : Boolean(repo && hasInlineRecycleRule(repo))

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
      if (!repo || !recycleHost) {
        return
      }
      promptConfigureWorkspaceRecycle({ t, repo, recycleHost, reason })
    },
    [recycleHost, repo, t]
  )

  const handleRecycleSelect = useCallback(() => {
    if (!eligible || !repo || !recycleHost || !worktree.instanceId) {
      return
    }
    onBeforeAction?.()
    if (blockReason) {
      promptConfigureRecycle(blockReason)
      return
    }
    const pendingTarget: PendingRecycleTarget = {
      repoId: repo.id,
      hostId: recycleHost.id,
      environmentId,
      worktreeId: worktree.id,
      expectedInstanceId: worktree.instanceId
    }
    const actions = projectWorktreeRecycleActions(repo.id, environmentId)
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
          (Boolean(environmentId) || repo.worktreeRecycleApprovedRuleHash !== freshRule.hash)
        ) {
          setError('')
          setDialogRule(freshRule)
          dialogActiveRef.current = true
          setTarget(pendingTarget)
          return
        }
        startBackgroundWorkspaceRecycle({
          repoId: pendingTarget.repoId,
          hostId: pendingTarget.hostId,
          environmentId: pendingTarget.environmentId,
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
  }, [
    blockReason,
    eligible,
    environmentId,
    onBeforeAction,
    promptConfigureRecycle,
    recycleHost,
    repo,
    t,
    worktree
  ])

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
      hostId: confirmedTarget.hostId,
      environmentId: confirmedTarget.environmentId,
      target: {
        worktreeId: confirmedTarget.worktreeId,
        expectedInstanceId: confirmedTarget.expectedInstanceId
      },
      rule: confirmedRule,
      workspaceLabel: resolveWorktreeDisplayName(worktree)
    })
  }, [busy, dialogRule, target, worktree])

  return {
    showRecycleAction: eligible,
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
