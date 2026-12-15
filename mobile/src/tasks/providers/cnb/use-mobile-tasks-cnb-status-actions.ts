import { useCallback } from 'react'
import { translate } from '../../../i18n/mobile-i18n'
import { triggerError } from '../../../platform/haptics/haptics'
import type { TaskItem } from '../../mobile-tasks-project-workspace-types'
import type { ProjectFileMergeActionsModel } from '../../project-board/use-mobile-tasks-project-file-merge-actions'
import { cnbIssueStateUpdate, cnbPullStateUpdate } from './mobile-cnb-operations'
import { cnbTaskFailureMessage } from './mobile-cnb-task-mapping'

export function useMobileTasksCnbStatusActions(
  model: Pick<
    ProjectFileMergeActionsModel,
    | 'captureTaskListRefresh'
    | 'client'
    | 'isOtherItemOpen'
    | 'setActionItem'
    | 'setError'
    | 'tryBeginMutation'
  >
) {
  const {
    captureTaskListRefresh,
    client,
    isOtherItemOpen,
    setActionItem,
    setError,
    tryBeginMutation
  } = model

  const toggleCnbStatus = useCallback(
    async (item: Extract<TaskItem, { provider: 'cnb' }>): Promise<void> => {
      if (!client || item.source.state === 'merged') {
        return
      }
      const finish = tryBeginMutation()
      if (!finish) {
        return
      }
      const refreshList = captureTaskListRefresh()
      setError('')
      const nextState = item.source.state === 'closed' ? 'open' : 'closed'
      try {
        const updated =
          item.source.type === 'issue'
            ? cnbIssueStateUpdate.interpret(
                await cnbIssueStateUpdate.request(client, {
                  repo: `id:${item.source.repoId}`,
                  number: item.source.number,
                  state: nextState
                })
              )
            : cnbPullStateUpdate.interpret(
                await cnbPullStateUpdate.request(client, {
                  repo: `id:${item.source.repoId}`,
                  number: item.source.number,
                  state: nextState
                })
              )
        if (!updated.ok) {
          throw new Error(cnbTaskFailureMessage(updated.reason, translate))
        }
        if (!isOtherItemOpen(item)) {
          setActionItem(null)
        }
        refreshList()
      } catch (err) {
        if (!isOtherItemOpen(item)) {
          triggerError()
          setError(
            err instanceof Error
              ? err.message
              : translate('tasks.cnb.updateItemFailed', 'Failed to update CNB item')
          )
        }
      } finally {
        finish()
      }
    },
    [captureTaskListRefresh, client, isOtherItemOpen, setActionItem, setError, tryBeginMutation]
  )

  return { toggleCnbStatus }
}
