import { useCallback, useMemo } from 'react'
import { toast } from 'sonner'
import type { PreloadApi } from '../../../../../preload/api-types'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { INTEGRATION_SETTING_TARGET_IDS } from '@/components/settings/integrations/integrations-search'
import { getWorkItemRepo } from '@/lib/work-items/work-item-repo-row'
import {
  buildCnbWorkItemWorkspaceAttachmentIndex,
  findCnbWorkItemWorkspaceAttachment,
  findCnbWorkItemWorkspaceAttachmentInIndex
} from '@/lib/work-items/cnb/cnb-work-item-workspace-attachment'
import { activateAndRevealWorktreeWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { workspaceNavigationRequested } from '@/lib/workspace/activation/worktree-activation-outcome'
import {
  cnbLinkedWorkItem,
  cnbMissionResourceToTaskRow,
  cnbRowWorkItemType,
  cnbWorkspaceSeed,
  cnbRowSourceContext
} from './cnb-work-item'
import type { TaskPageComposerActionsModel } from '../use-task-page-composer-actions'
import type { CnbMissionResource, CnbTaskRow } from '../../../../../shared/cnb/cnb-tasks'
import type { Worktree } from '../../../../../shared/worktree/types'

type CnbApi = NonNullable<PreloadApi['cnb']>

export function openAttachedCnbWorkspace(attached: Worktree, type: 'issue' | 'pr'): boolean {
  const result = activateAndRevealWorktreeWithOutcome(attached.id, {
    navigationIntent: 'user-open',
    executionHostId: attached.hostId
  })
  if (!workspaceNavigationRequested(result)) {
    toast.error(
      type === 'pr'
        ? translate(
            'cnb.tasks.openAttachedPullFailed',
            'Unable to open the workspace attached to this pull request.'
          )
        : translate(
            'cnb.tasks.openAttachedIssueFailed',
            'Unable to open the workspace attached to this issue.'
          )
    )
    return false
  }
  return true
}

function openCnbComposer(
  model: TaskPageComposerActionsModel,
  api: CnbApi | undefined,
  row: CnbTaskRow
): void {
  const type = cnbRowWorkItemType(row)
  const repo = getWorkItemRepo(model.repos, row)
  const openComposer = (baseBranch?: string): void => {
    model.openModal('new-workspace-composer', {
      linkedWorkItem: cnbLinkedWorkItem(row),
      taskSourceContext: cnbRowSourceContext(repo),
      prefilledName: cnbWorkspaceSeed(row),
      initialRepoId: row.repoId,
      ...(baseBranch ? { initialBaseBranch: baseBranch } : {}),
      telemetrySource: 'sidebar'
    })
  }
  if (type !== 'pr' || !api) {
    openComposer()
    return
  }
  void api.pullDetail({ repoId: row.repoId, number: row.number }).then(
    (result) =>
      openComposer(result.ok && result.detail.headRef ? result.detail.headRef : undefined),
    () => openComposer()
  )
}

/**
 * Start or resume a workspace from a CNB row. A PR starts from its head branch (fetched on demand
 * because the list row carries no head ref); an issue starts from the repo's base ref.
 */
export function useCnbOpenWorkItem(
  model: TaskPageComposerActionsModel,
  api: CnbApi | undefined
): (row: CnbTaskRow) => void {
  return useCallback(
    (row: CnbTaskRow) => {
      const type = cnbRowWorkItemType(row)
      const attached = findCnbWorkItemWorkspaceAttachment(
        useAppStore.getState().allWorktrees(),
        row.repoId,
        type,
        row.number,
        row.url
      )
      if (attached) {
        openAttachedCnbWorkspace(attached, type)
        return
      }
      openCnbComposer(model, api, row)
    },
    [api, model]
  )
}

export function useCnbOpenIntegrations(): () => void {
  return useCallback(() => {
    const { openSettingsPage, openSettingsTarget } = useAppStore.getState()
    openSettingsPage()
    openSettingsTarget({
      pane: 'integrations',
      repoId: null,
      sectionId: INTEGRATION_SETTING_TARGET_IDS.cnb
    })
  }, [])
}

/** Always starts a new workspace (the row menu's "Start new workspace"), ignoring any attachment. */
export function useCnbNewWorkItem(
  model: TaskPageComposerActionsModel,
  api: CnbApi | undefined
): (row: CnbTaskRow) => void {
  return useCallback(
    (row: CnbTaskRow) => {
      openCnbComposer(model, api, row)
    },
    [api, model]
  )
}

export function useCnbWorkspaceAttachmentIndex(
  model: TaskPageComposerActionsModel
): ReadonlyMap<string, readonly Worktree[]> {
  return useMemo(
    () => buildCnbWorkItemWorkspaceAttachmentIndex(model.allWorktrees),
    [model.allWorktrees]
  )
}

/** Resolves the workspace attached to a CNB task row, if any. */
export function useCnbWorkspaceAttachment(
  index: ReadonlyMap<string, readonly Worktree[]>
): (row: CnbTaskRow) => Worktree | null {
  return useCallback(
    (row: CnbTaskRow) =>
      findCnbWorkItemWorkspaceAttachmentInIndex(
        index,
        row.repoId,
        cnbRowWorkItemType(row),
        row.number,
        row.url
      ),
    [index]
  )
}

/** Resolves the workspace attached to a CNB mission resource, if any. */
export function useCnbMissionResourceAttachment(
  index: ReadonlyMap<string, readonly Worktree[]>,
  repoIdBySlug: ReadonlyMap<string, string>
): (resource: CnbMissionResource) => Worktree | null {
  return useCallback(
    (resource: CnbMissionResource) =>
      findCnbWorkItemWorkspaceAttachmentInIndex(
        index,
        repoIdBySlug.get(resource.repoSlug.toLowerCase()),
        resource.kind === 'pull-request' ? 'pr' : 'issue',
        resource.number,
        resource.url
      ),
    [index, repoIdBySlug]
  )
}

export function useCnbMissionWorkspaceActions({
  repoIdBySlug,
  onStartRowWorkspace,
  onUseNewRowWorkspace
}: {
  repoIdBySlug: ReadonlyMap<string, string>
  onStartRowWorkspace: (row: CnbTaskRow) => void
  onUseNewRowWorkspace: (row: CnbTaskRow) => void
}): {
  canStartWorkspace: (resource: CnbMissionResource) => boolean
  onStartWorkspace: (resource: CnbMissionResource) => void
  onUseNewWorkspace: (resource: CnbMissionResource) => void
} {
  const canStartWorkspace = useCallback(
    (resource: CnbMissionResource) => repoIdBySlug.has(resource.repoSlug.toLowerCase()),
    [repoIdBySlug]
  )
  const onStartWorkspace = useCallback(
    (resource: CnbMissionResource) => {
      const repoId = repoIdBySlug.get(resource.repoSlug.toLowerCase())
      if (repoId) {
        onStartRowWorkspace(cnbMissionResourceToTaskRow(resource, repoId))
        return
      }
      const type = resource.kind === 'pull-request' ? 'pr' : 'issue'
      const attached = findCnbWorkItemWorkspaceAttachment(
        useAppStore.getState().allWorktrees(),
        null,
        type,
        resource.number,
        resource.url
      )
      if (attached) {
        openAttachedCnbWorkspace(attached, type)
      }
    },
    [onStartRowWorkspace, repoIdBySlug]
  )
  const onUseNewWorkspace = useCallback(
    (resource: CnbMissionResource) => {
      const repoId = repoIdBySlug.get(resource.repoSlug.toLowerCase())
      if (repoId) {
        onUseNewRowWorkspace(cnbMissionResourceToTaskRow(resource, repoId))
      }
    },
    [onUseNewRowWorkspace, repoIdBySlug]
  )
  return { canStartWorkspace, onStartWorkspace, onUseNewWorkspace }
}
