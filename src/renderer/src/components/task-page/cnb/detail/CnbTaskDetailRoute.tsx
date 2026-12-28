import { CnbIssueDetailPanel } from './CnbIssueDetailPanel'
import { CnbPullDetailPanel } from './CnbPullDetailPanel'
import { cnbRowWorkItemType } from '../cnb-work-item'
import type { PreloadApi } from '../../../../../../preload/api-types'
import type { CnbTaskRow } from '../../../../../../shared/cnb/cnb-tasks'
import type { Worktree } from '../../../../../../shared/worktree/types'

type CnbApi = NonNullable<PreloadApi['cnb']>

/** Routes a selected CNB row to its issue or PR detail panel; PRs can open on the Checks tab. */
export function CnbTaskDetailRoute({
  api,
  row,
  attachedWorkspace = null,
  initialChecks,
  onBack,
  onChanged,
  onStartWorkspace,
  onUseNewWorkspace
}: {
  api: CnbApi
  row: CnbTaskRow
  attachedWorkspace?: Worktree | null
  initialChecks: boolean
  onBack: () => void
  onChanged: () => void
  onStartWorkspace: (row: CnbTaskRow) => void
  onUseNewWorkspace?: (row: CnbTaskRow) => void
}): React.JSX.Element {
  return cnbRowWorkItemType(row) === 'pr' ? (
    <CnbPullDetailPanel
      api={api}
      row={row}
      attachedWorkspace={attachedWorkspace}
      initialTab={initialChecks ? 'checks' : undefined}
      onBack={onBack}
      onChanged={onChanged}
      onStartWorkspace={onStartWorkspace}
      onUseNewWorkspace={onUseNewWorkspace}
    />
  ) : (
    <CnbIssueDetailPanel
      api={api}
      row={row}
      attachedWorkspace={attachedWorkspace}
      onBack={onBack}
      onChanged={onChanged}
      onStartWorkspace={onStartWorkspace}
      onUseNewWorkspace={onUseNewWorkspace}
    />
  )
}
