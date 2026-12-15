import { translate } from '../../../i18n/mobile-i18n'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { TaskItem } from '../../mobile-tasks-project-workspace-types'
import type { DetailComment, DetailPayload } from '../../mobile-tasks-provider-detail-types'
import { cnbIssueDetailRead, cnbPullDetailRead } from './mobile-cnb-operations'
import {
  cnbCheckStateToSummary,
  cnbTaskFailureMessage,
  cnbTaskStateToMobileState
} from './mobile-cnb-task-mapping'

export type CnbDetailLoaded = {
  payload: Extract<DetailPayload, { provider: 'cnb' }>
  hydratedSourcePatch: Partial<Extract<TaskItem, { provider: 'cnb' }>['source']>
}

export async function fetchCnbItemDetail(
  client: RpcClient,
  item: Extract<TaskItem, { provider: 'cnb' }>
): Promise<CnbDetailLoaded> {
  const { repoId, number, type } = item.source
  if (type === 'issue') {
    const reply = await cnbIssueDetailRead.request(
      client,
      { repo: `id:${repoId}`, number },
      { timeoutMs: 30_000 }
    )
    const result = cnbIssueDetailRead.interpret(reply)
    if (!result.ok) {
      throw new Error(cnbTaskFailureMessage(result.reason, translate))
    }
    const { detail } = result
    const labels = detail.labels.map((label) => label.name).filter(Boolean)
    const comments: DetailComment[] = detail.comments.map((comment) => ({
      id: comment.id,
      author: comment.author,
      body: comment.body,
      createdAt: comment.createdAt ?? undefined
    }))
    return {
      payload: {
        provider: 'cnb',
        body: detail.body,
        comments,
        labels,
        assignees: detail.assignees
      },
      hydratedSourcePatch: {
        title: detail.title,
        state: detail.state,
        labels,
        assignees: detail.assignees,
        author: detail.author ?? item.source.author,
        url: detail.url || item.source.url,
        updatedAt: detail.updatedAt ?? item.source.updatedAt
      }
    }
  }

  const reply = await cnbPullDetailRead.request(
    client,
    { repo: `id:${repoId}`, number },
    { timeoutMs: 30_000 }
  )
  const result = cnbPullDetailRead.interpret(reply)
  if (!result.ok) {
    throw new Error(cnbTaskFailureMessage(result.reason, translate))
  }
  const { detail } = result
  const labels = detail.labels.map((label) => label.name).filter(Boolean)
  const checksSummary = cnbCheckStateToSummary(detail.checks, detail.checksSummary)
  const comments: DetailComment[] = [
    ...detail.comments.map((comment) => ({
      id: comment.id,
      author: comment.author,
      body: comment.body,
      createdAt: comment.createdAt ?? undefined
    })),
    ...detail.reviews
      .filter((review) => review.body.trim().length > 0)
      .map((review) => ({
        id: `review:${review.id}`,
        author: review.author,
        body: review.body
      }))
  ]
  return {
    payload: {
      provider: 'cnb',
      body: detail.body,
      comments,
      labels,
      assignees: detail.reviewers.map((reviewer) => reviewer.login),
      reviewers: detail.reviewers,
      headRef: detail.headRef,
      baseRef: detail.baseRef,
      headSha: detail.headSha ?? null,
      checksSummary,
      mergeable: detail.mergeable
    },
    hydratedSourcePatch: {
      title: detail.title,
      state: cnbTaskStateToMobileState(detail.state, detail.isDraft),
      labels,
      reviewers: detail.reviewers,
      branchName: detail.headRef,
      baseRefName: detail.baseRef,
      headSha: detail.headSha ?? undefined,
      checksSummary,
      mergeable: detail.mergeable,
      author: detail.author ?? item.source.author,
      url: detail.url || item.source.url,
      updatedAt: detail.updatedAt ?? item.source.updatedAt
    }
  }
}
