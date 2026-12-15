import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'
import {
  cnbCreateIssueResultSchema,
  cnbIssueDetailResultSchema,
  cnbPrBaseResultSchema,
  cnbPullDetailResultSchema,
  cnbRepoSlugSchema,
  cnbStatusSchema,
  cnbTaskListPageSchema,
  cnbViewerSchema,
  cnbWriteResultSchema
} from './cnb-reply-schema'

export const cnbStatusProbe = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'cnb.status-or-skip',
    method: 'cnb.status',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('cnb-status', cnbStatusSchema)
  })
)

export const cnbViewerRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'cnb.viewer-or-skip',
    method: 'cnb.viewer',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('cnb-viewer', cnbViewerSchema)
  })
)

export const cnbRepoSlugRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'cnb.repo-slug-or-skip',
    method: 'cnb.repoSlug',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('cnb-repo-slug', cnbRepoSlugSchema)
  })
)

export const cnbWorkItemListRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'cnb.list-work-items',
    method: 'cnb.listWorkItems',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('cnb-work-item-list', cnbTaskListPageSchema)
  })
)

export const cnbIssueDetailRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'cnb.issue-detail',
    method: 'cnb.issueDetail',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('cnb-issue-detail', cnbIssueDetailResultSchema)
  })
)

export const cnbPullDetailRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'cnb.pull-detail',
    method: 'cnb.pullDetail',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('cnb-pull-detail', cnbPullDetailResultSchema)
  })
)

export const cnbIssueCreate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'cnb.create-issue',
    method: 'cnb.createIssue',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('cnb-create-issue', cnbCreateIssueResultSchema)
  })
)

export const cnbIssueStateUpdate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'cnb.update-issue-state',
    method: 'cnb.updateIssueState',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('cnb-update-issue-state', cnbWriteResultSchema)
  })
)

export const cnbItemCommentWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'cnb.add-comment',
    method: 'cnb.addComment',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('cnb-add-comment', cnbWriteResultSchema)
  })
)

export const cnbPullStateUpdate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'cnb.update-pull-state',
    method: 'cnb.updatePullState',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('cnb-update-pull-state', cnbWriteResultSchema)
  })
)

export const cnbPullMerge = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'cnb.merge-pull',
    method: 'cnb.mergePull',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('cnb-merge-pull', cnbWriteResultSchema)
  })
)

export const cnbPrBaseResolve = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'cnb.resolve-pr-base',
    method: 'cnb.resolvePrBase',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('cnb-pr-base', cnbPrBaseResultSchema)
  })
)
