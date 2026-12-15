import type { CnbTaskKind } from '../../../../../src/shared/cnb/cnb-tasks'
import type { PickerOption } from '../../../components/sheets/PickerModal'
import type { Translate } from '../../../i18n/mobile-i18n'
import type { ConnectionPresentationModel } from '../../screen-state/use-mobile-tasks-connection-presentation'
import type { CnbTaskPreset } from '../../mobile-tasks-view-state-types'
import { normalizeCnbPreset } from './mobile-cnb-task-mapping'

export function cnbKindOptions(t: Translate): PickerOption<CnbTaskKind>[] {
  return [
    {
      value: 'issues',
      label: t('tasks.options.issues', 'Issues'),
      subtitle: t('tasks.options.cnbIssuesDescription', 'CNB issues')
    },
    {
      value: 'pull-requests',
      label: t('tasks.options.pullRequestsKind', 'Pull requests'),
      subtitle: t('tasks.options.cnbPullRequestsDescription', 'CNB pull requests')
    }
  ]
}

export function cnbPresetOptions(t: Translate, kind: CnbTaskKind): PickerOption<CnbTaskPreset>[] {
  if (kind === 'pull-requests') {
    return [
      { value: 'open', label: t('tasks.options.openState', 'Open') },
      { value: 'mine', label: t('tasks.options.mine', 'Mine') },
      { value: 'reviewing', label: t('tasks.options.needsReview', 'Needs review') },
      { value: 'merged', label: t('tasks.options.mergedState', 'Merged') },
      { value: 'closed', label: t('tasks.options.closedState', 'Closed') },
      { value: 'all', label: t('tasks.options.all', 'All') }
    ]
  }
  return [
    { value: 'open', label: t('tasks.options.openState', 'Open') },
    { value: 'mine', label: t('tasks.options.assignedToMe', 'Assigned to me') },
    { value: 'closed', label: t('tasks.options.closedState', 'Closed') },
    { value: 'all', label: t('tasks.options.all', 'All') }
  ]
}

export function cnbListHeading(t: Translate, kind: CnbTaskKind, preset: CnbTaskPreset): string {
  if (kind === 'pull-requests') {
    switch (preset) {
      case 'open':
        return t('tasks.providerItemList.openPullRequests', 'Open pull requests')
      case 'mine':
        return t('tasks.providerItemList.yourPullRequests', 'Your pull requests')
      case 'reviewing':
        return t('tasks.providerItemList.needsYourReview', 'Needs your review')
      case 'merged':
        return t('tasks.options.mergedState', 'Merged')
      case 'closed':
        return t('tasks.options.closedState', 'Closed')
      case 'all':
        return t('tasks.options.all', 'All')
    }
  }
  switch (preset) {
    case 'mine':
      return t('tasks.providerItemList.assignedToYou', 'Assigned to you')
    case 'closed':
      return t('tasks.options.closedState', 'Closed')
    case 'all':
      return t('tasks.options.all', 'All')
    case 'open':
    case 'reviewing':
    case 'merged':
      return t('tasks.providerItemList.openIssues', 'Open issues')
  }
}

export function selectMobileTasksCnbKind(model: ConnectionPresentationModel, kind: CnbTaskKind) {
  const nextPreset = normalizeCnbPreset(kind, model.cnbPreset)
  model.setCnbKind(kind)
  model.setCnbPreset(nextPreset)
  model.persistTaskResumeState({ cnbMode: kind, cnbPreset: nextPreset })
}

export function selectMobileTasksCnbPreset(
  model: ConnectionPresentationModel,
  preset: CnbTaskPreset
) {
  model.setCnbPreset(preset)
  model.persistTaskResumeState({ cnbMode: model.cnbKind, cnbPreset: preset })
}

export function restoreMobileTasksCnbView(model: ConnectionPresentationModel) {
  const resume = model.taskResumeRef.current
  const nextKind = resume.cnbMode === 'pull-requests' ? 'pull-requests' : 'issues'
  const nextPreset = normalizeCnbPreset(nextKind, resume.cnbPreset)
  const nextQuery = resume.cnbQuery ?? ''
  model.setCnbKind(nextKind)
  model.setCnbPreset(nextPreset)
  model.setQuery(nextQuery)
  model.setAppliedQuery(nextQuery.trim())
}
