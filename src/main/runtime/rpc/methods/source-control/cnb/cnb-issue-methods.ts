import { CnbIssueReference } from '../../../../../../shared/rpc-contract/source-control/cnb-issue-params'
import { closeLinkedCnbIssue, readLinkedCnbIssue } from '../../../../../cnb/linked-issue'
import { defineMethod } from '../../../core'
import { CNB_TASK_METHODS } from './cnb-task-methods'

export const CNB_ISSUE_METHODS = [
  defineMethod({
    name: 'cnb.getIssueStatus',
    callers: { phone: 'execution-host', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: CnbIssueReference,
    handler: ({ url }) => readLinkedCnbIssue(url)
  }),
  defineMethod({
    name: 'cnb.closeIssue',
    callers: { phone: 'execution-host', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: CnbIssueReference,
    handler: ({ url }) => closeLinkedCnbIssue(url)
  }),
  ...CNB_TASK_METHODS
]
