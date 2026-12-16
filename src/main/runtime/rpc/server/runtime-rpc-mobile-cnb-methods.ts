import { MOBILE_PROMPT_STASH_RPC_METHODS } from './runtime-rpc-mobile-prompt-stash-methods'

export const MOBILE_CNB_RPC_METHODS = [
  'cnb.addComment',
  'cnb.closeIssue',
  'cnb.createIssue',
  'cnb.getIssueStatus',
  'cnb.issueDetail',
  'cnb.listWorkItems',
  'cnb.mergePull',
  'cnb.pullDetail',
  'cnb.repoSlug',
  'cnb.resolvePrBase',
  'cnb.status',
  'cnb.updateIssueState',
  'cnb.updatePullState',
  'cnb.viewer',
  'hostedReview.mutateCnb'
] as const

export const MOBILE_FORK_EXECUTION_HOST_METHODS = [
  ...MOBILE_CNB_RPC_METHODS,
  ...MOBILE_PROMPT_STASH_RPC_METHODS
] as const
