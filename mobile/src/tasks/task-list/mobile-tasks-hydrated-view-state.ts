import {
  isTaskProvider,
  resolveVisibleTaskProvider,
  type TaskProvider
} from '../../../../src/shared/work-items/task-providers'
import { normalizeJiraFilter } from '../providers/jira/mobile-jira-issue-filters'
import { normalizeCnbKind, normalizeCnbPreset } from '../providers/cnb/mobile-cnb-task-mapping'
import type { RuntimeTaskSettings, TaskResumeState } from '../mobile-tasks-view-state-types'
import {
  githubKindFromQuery,
  normalizeGitHubPreset,
  normalizeLinearFilter
} from '../item-detail/mobile-tasks-item-mapping'
import { getTaskPresetQuery } from '../../../../src/shared/work-items/task-preset-query'
import { scopeGitHubTaskSearch } from '../../../../src/shared/work-items/task-github-search'

export type HydratedTaskViewState = {
  provider: TaskProvider
  githubPreset: ReturnType<typeof normalizeGitHubPreset>
  defaultGithubPreset: ReturnType<typeof normalizeGitHubPreset>
  githubKind: ReturnType<typeof githubKindFromQuery>
  cnbKind: ReturnType<typeof normalizeCnbKind>
  cnbPreset: ReturnType<typeof normalizeCnbPreset>
  linearFilter: ReturnType<typeof normalizeLinearFilter>
  jiraFilter: ReturnType<typeof normalizeJiraFilter>
  query: string
  appliedQuery: string
}

export function resolveHydratedTaskViewState(args: {
  settings: RuntimeTaskSettings
  resume: TaskResumeState
  requestedTaskSource: TaskProvider | undefined
  visibleProviders: TaskProvider[]
}): HydratedTaskViewState {
  const { settings, resume, requestedTaskSource, visibleProviders } = args
  const provider =
    requestedTaskSource && visibleProviders.includes(requestedTaskSource)
      ? requestedTaskSource
      : resolveVisibleTaskProvider(
          isTaskProvider(settings.defaultTaskSource) ? settings.defaultTaskSource : undefined,
          visibleProviders
        )
  // A cleared preset preserves the typed query; an absent preset uses the host default.
  const githubPreset =
    resume.githubItemsPreset === null
      ? normalizeGitHubPreset(settings.defaultTaskViewPreset)
      : normalizeGitHubPreset(resume.githubItemsPreset ?? settings.defaultTaskViewPreset)
  const githubQuery =
    resume.githubItemsPreset === null
      ? (resume.githubItemsQuery ?? '')
      : getTaskPresetQuery(githubPreset)
  const cnbKind = normalizeCnbKind(resume.cnbMode)
  const cnbPreset = normalizeCnbPreset(cnbKind, resume.cnbPreset)
  const query =
    provider === 'github'
      ? githubQuery
      : provider === 'linear'
        ? (resume.linearQuery ?? '')
        : provider === 'jira'
          ? (resume.jiraQuery ?? '')
          : provider === 'cnb'
            ? (resume.cnbQuery ?? '')
            : ''
  return {
    provider,
    githubPreset,
    defaultGithubPreset: normalizeGitHubPreset(settings.defaultTaskViewPreset),
    githubKind: githubKindFromQuery(githubQuery, githubPreset),
    cnbKind,
    cnbPreset,
    linearFilter: normalizeLinearFilter(resume.linearPreset),
    jiraFilter: normalizeJiraFilter(resume.jiraPreset),
    query,
    appliedQuery:
      provider === 'github'
        ? scopeGitHubTaskSearch(githubQuery, githubKindFromQuery(githubQuery, githubPreset))
        : query
  }
}
