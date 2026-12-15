import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import type { JiraIssueFilter } from '../../../../src/shared/jira/jira-types'
import { translate } from '../../i18n/mobile-i18n'
import {
  normalizeGitHubPreset,
  githubKindFromQuery,
  normalizeLinearFilter
} from '../item-detail/mobile-tasks-item-mapping'
import { getTaskPresetQuery } from '../../../../src/shared/work-items/task-preset-query'
import { scopeGitHubTaskSearch } from '../../../../src/shared/work-items/task-github-search'
import { normalizeJiraFilter } from '../providers/jira/mobile-jira-issue-filters'
import { restoreMobileTasksCnbView } from '../providers/cnb/mobile-cnb-filter-options'
import { linearWorkspaceSelect } from '../screen-state/mobile-task-runtime-operations'
import {
  TrackerAccountDestinationError,
  trackerAccountWriteClient
} from '../task-list/tracker-account-host'
import type {
  GitHubMode,
  GitHubPreset,
  GitLabView,
  LinearFilter
} from '../mobile-tasks-view-state-types'

// Restores the provider's last view and query so switching sources round-trips.
export function selectMobileTasksProvider(model: ConnectionPresentationModel, next: TaskProvider) {
  const {
    githubPreset,
    persistTaskSource,
    setAppliedQuery,
    setGithubKind,
    setGithubMode,
    setGithubPreset,
    setItems,
    setLinearFilter,
    setJiraFilter,
    setProvider,
    setQuery,
    taskResumeRef
  } = model
  const resume = taskResumeRef.current
  persistTaskSource(next)
  setProvider(next)
  setItems([])
  if (next === 'github') {
    const nextMode = resume.githubMode === 'project' ? 'project' : 'items'
    setGithubMode(nextMode)
    if (nextMode === 'project') {
      setQuery('')
      setAppliedQuery('')
      return
    }
    const preset =
      resume.githubItemsPreset === null
        ? githubPreset
        : normalizeGitHubPreset(resume.githubItemsPreset ?? githubPreset)
    const nextQuery =
      resume.githubItemsPreset === null
        ? (resume.githubItemsQuery ?? '')
        : getTaskPresetQuery(preset)
    const nextKind = githubKindFromQuery(nextQuery, preset)
    setGithubPreset(preset)
    setGithubKind(nextKind)
    setQuery(nextQuery)
    setAppliedQuery(scopeGitHubTaskSearch(nextQuery, nextKind))
  } else if (next === 'linear' || next === 'jira') {
    const nextQuery = next === 'linear' ? (resume.linearQuery ?? '') : (resume.jiraQuery ?? '')
    if (next === 'linear') {
      setLinearFilter(normalizeLinearFilter(resume.linearPreset))
    } else {
      setJiraFilter(normalizeJiraFilter(resume.jiraPreset))
    }
    setQuery(nextQuery)
    setAppliedQuery(nextQuery.trim())
  } else if (next === 'cnb') {
    restoreMobileTasksCnbView(model)
  } else {
    setQuery('')
    setAppliedQuery('')
  }
}

export function selectMobileTasksGitHubKind(model: ConnectionPresentationModel, kind: GitHubMode) {
  const {
    persistTaskResumeState,
    setAppliedQuery,
    setGithubKind,
    setGithubMode,
    setGithubPreset,
    setItems,
    setQuery
  } = model
  if (kind === 'project') {
    setGithubMode('project')
    setItems([])
    persistTaskResumeState({ githubMode: 'project' })
    return
  }
  const preset = kind === 'prs' ? 'prs' : 'issues'
  const nextQuery = getTaskPresetQuery(preset)
  setGithubMode('items')
  setGithubKind(kind)
  setGithubPreset(preset)
  setQuery(nextQuery)
  setAppliedQuery(nextQuery)
  persistTaskResumeState({
    githubMode: 'items',
    githubItemsPreset: preset,
    githubItemsQuery: nextQuery
  })
}

export function selectMobileTasksGitHubPreset(
  model: ConnectionPresentationModel,
  preset: GitHubPreset
) {
  const nextQuery = getTaskPresetQuery(preset)
  model.setGithubMode('items')
  model.setGithubKind(preset === 'issues' || preset === 'my-issues' ? 'issues' : 'prs')
  model.setGithubPreset(preset)
  model.setQuery(nextQuery)
  model.setAppliedQuery(nextQuery)
  model.persistTaskResumeState({ githubItemsPreset: preset, githubItemsQuery: nextQuery })
}

export function selectMobileTasksGitLabView(model: ConnectionPresentationModel, view: GitLabView) {
  model.setGitlabView(view)
  if (view === 'todos') {
    // GitLab Todos has no server search query; clear item filters instead of carrying an invisible one.
    model.setQuery('')
    model.setAppliedQuery('')
  }
}

export function selectMobileTasksGitLabInboxSource(
  model: ConnectionPresentationModel,
  repoId: string | null
): void {
  if (model.selectedGitLabTodoRepoId !== repoId) {
    model.setSelectedGitLabTodoRepoId(repoId)
    model.setItems([])
  }
}

export function selectMobileTasksLinearFilter(
  model: ConnectionPresentationModel,
  filter: LinearFilter
) {
  model.setLinearFilter(filter)
  model.setQuery('')
  model.setAppliedQuery('')
  model.persistTaskResumeState({ linearPreset: filter, linearQuery: '' })
}

export function selectMobileTasksJiraFilter(
  model: ConnectionPresentationModel,
  filter: JiraIssueFilter
) {
  model.setJiraFilter(filter)
  model.setQuery('')
  model.setAppliedQuery('')
  model.persistTaskResumeState({ jiraPreset: filter, jiraQuery: '' })
}

export function selectMobileTasksLinearWorkspace(
  model: ConnectionPresentationModel,
  workspaceId: string
) {
  const {
    client,
    clientRef,
    hostCapabilities,
    hostId,
    linearAccountBindingRef,
    loadLinearContext,
    setError
  } = model
  model.setSelectedLinearWorkspaceId(workspaceId)
  model.setSelectedLinearTeamIds(new Set())
  if (!client) {
    return
  }
  const binding = linearAccountBindingRef.current
  const isCurrent = () =>
    linearAccountBindingRef.current === binding && (!clientRef || clientRef.current === client)
  void trackerAccountWriteClient(linearAccountBindingRef, client, {
    pairedHostId: hostId,
    hostCapabilities
  })
    .then((target) => {
      if (!isCurrent()) {
        return
      }
      return linearWorkspaceSelect.request(target, { workspaceId }).then(() => {
        if (isCurrent()) {
          return loadLinearContext()
        }
      })
    })
    .catch((err) => {
      if (!isCurrent()) {
        return
      }
      if (err instanceof TrackerAccountDestinationError && err.requiresReopen) {
        linearAccountBindingRef.current = null
        model.setShowFilterSheet?.(false)
      }
      // Show the workspace the desktop kept, not the one picked here.
      void loadLinearContext().catch(() => {})
      setError(
        err instanceof Error
          ? err.message
          : translate('tasks.filterPickers.switchWorkspaceFailed', 'Failed to switch workspace')
      )
    })
}

export { mobileTasksFilterCount, resetMobileTasksFilters } from './mobile-tasks-filter-reset'
