import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { getDefaultPresetForGitHubTaskKind } from '../../../../src/shared/work-items/task-github-search'
import { normalizeGitHubPreset } from '../item-detail/mobile-tasks-item-mapping'
import {
  selectMobileTasksGitHubPreset,
  selectMobileTasksGitLabInboxSource,
  selectMobileTasksJiraFilter,
  selectMobileTasksLinearFilter
} from './mobile-tasks-filter-selection'

function githubPresetIsDefault(model: ConnectionPresentationModel): boolean {
  return (
    model.githubPreset === getDefaultPresetForGitHubTaskKind(model.githubKind) ||
    model.githubPreset === model.defaultGitHubPreset
  )
}

function reposNarrowed(model: ConnectionPresentationModel): boolean {
  return model.effectiveRepoIds.size > 0 && model.effectiveRepoIds.size < model.hostedRepos.length
}

/** How many filters differ from their defaults; the bar's filter button shows it. */
export function mobileTasksFilterCount(model: ConnectionPresentationModel): number {
  const { provider } = model
  const count = (...flags: boolean[]) => flags.filter(Boolean).length
  if (provider === 'github' && model.githubMode === 'project') {
    // Hidden fields are a display choice, like Linear's Show on rows, not a filter.
    return count(model.githubProjectSortOverride !== null)
  }
  if (provider === 'github') {
    return count(reposNarrowed(model), !githubPresetIsDefault(model), model.taskSort !== 'updated')
  }
  if (provider === 'cnb') {
    return count(reposNarrowed(model), model.cnbPreset !== 'open', model.taskSort !== 'updated')
  }
  if (provider === 'gitlab') {
    return model.gitlabView === 'todos'
      ? count(model.selectedGitLabTodoRepoId !== null, model.taskSort !== 'updated')
      : count(reposNarrowed(model), model.gitlabFilter !== 'opened', model.taskSort !== 'updated')
  }
  if (provider === 'linear') {
    const teams = model.selectedLinearTeamIds.size
    return count(
      teams > 0 && teams < model.linearTeams.length,
      model.linearFilter !== 'all',
      model.linearViewMode !== 'list',
      model.linearGroupBy !== 'none',
      model.linearOrderBy !== 'priority'
    )
  }
  return count(
    // One site is no narrowing even though its id is the selection.
    model.jiraConnection.sites.length > 1 &&
      Boolean(model.jiraConnection.selection) &&
      model.jiraConnection.selection !== 'all',
    model.jiraFilter !== 'assigned' && model.appliedQuery.trim() === '',
    model.taskSort !== 'updated'
  )
}

export function resetMobileTasksFilters(model: ConnectionPresentationModel): void {
  const { provider } = model
  if (provider === 'github' && model.githubMode === 'project') {
    model.setGithubProjectSortOverride(null)
    return
  }
  if (provider === 'gitlab' && model.gitlabView === 'todos') {
    selectMobileTasksGitLabInboxSource(model, null)
    model.setTaskSort('updated')
    return
  }
  if (provider === 'github' || provider === 'gitlab' || provider === 'cnb') {
    if (reposNarrowed(model)) {
      const all = new Set<string>()
      model.setSelectedRepoIds(all)
      model.persistRepoSelection(all, model.hostedRepos)
    }
    if (provider === 'github' && !githubPresetIsDefault(model)) {
      selectMobileTasksGitHubPreset(
        model,
        normalizeGitHubPreset(getDefaultPresetForGitHubTaskKind(model.githubKind))
      )
    } else if (provider === 'gitlab') {
      model.setGitlabFilter('opened')
    } else if (provider === 'cnb') {
      model.setCnbPreset('open')
      model.persistTaskResumeState({ cnbMode: model.cnbKind, cnbPreset: 'open' })
    }
    model.setTaskSort('updated')
    return
  }
  if (provider === 'linear') {
    const allTeams = new Set(model.linearTeams.map((team) => team.id))
    model.setSelectedLinearTeamIds(allTeams)
    model.persistLinearTeamSelection(allTeams, model.linearTeams)
    if (model.linearFilter !== 'all') {
      selectMobileTasksLinearFilter(model, 'all')
    }
    model.setLinearViewMode('list')
    model.setLinearGroupBy('none')
    model.setLinearOrderBy('priority')
    return
  }
  if (model.jiraConnection.sites.length > 1) {
    model.setJiraConnection((current) => ({ ...current, selection: 'all' }))
  }
  if (model.jiraFilter !== 'assigned') {
    selectMobileTasksJiraFilter(model, 'assigned')
  }
  model.setTaskSort('updated')
}
