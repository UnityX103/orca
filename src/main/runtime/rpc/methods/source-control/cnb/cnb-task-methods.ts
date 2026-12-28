import type { CnbTaskListPage } from '../../../../../../shared/cnb/cnb-tasks'
import {
  CnbAddCommentParams,
  CnbCreateIssueParams,
  CnbEmptyParams,
  CnbListWorkItemsParams,
  CnbMergePullParams,
  CnbRepoSelector,
  CnbResolvePrBaseParams,
  CnbUpdateIssueStateParams,
  CnbUpdatePullStateParams,
  CnbWorkItemTargetParams
} from '../../../../../../shared/rpc-contract/source-control/cnb-task-params'
import { getCnbCredentialStatus } from '../../../../../cnb/credentials'
import {
  createCnbIssue,
  readCnbIssueDetail,
  readCnbPullDetail,
  readCnbTaskList,
  readCnbViewer,
  writeCnbIssue,
  writeCnbPull
} from '../../../../../cnb/tasks'
import { defineMethod } from '../../../core'
import { resolveCnbPullStartPoint } from './cnb-pr-base'
import { resolveCnbRepoSlug } from './cnb-repo-slug'

export type CnbRepoWorkItemListResult = CnbTaskListPage & {
  skippedNonCnb?: boolean
}

export const CNB_TASK_METHODS = [
  defineMethod({
    name: 'cnb.status',
    callers: { phone: 'execution-host', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: CnbEmptyParams,
    handler: () => getCnbCredentialStatus()
  }),
  defineMethod({
    name: 'cnb.viewer',
    callers: { phone: 'execution-host', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: CnbEmptyParams,
    handler: () => readCnbViewer()
  }),
  defineMethod({
    name: 'cnb.repoSlug',
    callers: { phone: 'execution-host', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: CnbRepoSelector,
    handler: async (params, { runtime }) => ({
      slug: await resolveCnbRepoSlug(runtime, params.repo)
    })
  }),
  defineMethod({
    name: 'cnb.listWorkItems',
    callers: { phone: 'execution-host', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: CnbListWorkItemsParams,
    handler: async (params, { runtime }): Promise<CnbRepoWorkItemListResult> => {
      let repo
      try {
        repo = await runtime.showRepo(params.repo)
      } catch {
        return { ok: false, reason: 'repository-unavailable' }
      }
      const slug = await resolveCnbRepoSlug(runtime, params.repo)
      if (!slug) {
        return {
          ok: true,
          skippedNonCnb: true,
          items: [],
          page: params.page,
          hasNextPage: false,
          pageCount: 0,
          scope: null,
          failures: []
        }
      }
      return readCnbTaskList({
        repositories: [{ id: repo.id, slug }],
        kind: params.kind,
        filters: params.filters,
        page: params.page
      })
    }
  }),
  defineMethod({
    name: 'cnb.issueDetail',
    callers: { phone: 'execution-host', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: CnbWorkItemTargetParams,
    handler: async (params, { runtime }) => {
      const slug = await resolveCnbRepoSlug(runtime, params.repo)
      if (!slug) {
        return { ok: false as const, reason: 'repository-unavailable' as const }
      }
      return readCnbIssueDetail(slug, params.number)
    }
  }),
  defineMethod({
    name: 'cnb.pullDetail',
    callers: { phone: 'execution-host', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: CnbWorkItemTargetParams,
    handler: async (params, { runtime }) => {
      const slug = await resolveCnbRepoSlug(runtime, params.repo)
      if (!slug) {
        return { ok: false as const, reason: 'repository-unavailable' as const }
      }
      return readCnbPullDetail(slug, params.number)
    }
  }),
  defineMethod({
    name: 'cnb.createIssue',
    callers: { phone: 'execution-host', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: CnbCreateIssueParams,
    handler: async (params, { runtime }) => {
      const slug = await resolveCnbRepoSlug(runtime, params.repo)
      if (!slug) {
        return { ok: false as const, reason: 'repository-unavailable' }
      }
      return createCnbIssue(slug, {
        title: params.title,
        body: params.body,
        labels: params.labels,
        assignees: params.assignees
      })
    }
  }),
  defineMethod({
    name: 'cnb.updateIssueState',
    callers: { phone: 'execution-host', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: CnbUpdateIssueStateParams,
    handler: async (params, { runtime }) => {
      const slug = await resolveCnbRepoSlug(runtime, params.repo)
      if (!slug) {
        return { ok: false as const, reason: 'repository-unavailable' }
      }
      return writeCnbIssue(slug, params.number, {
        action: 'update',
        state: params.state,
        ...(params.stateReason ? { stateReason: params.stateReason } : {})
      })
    }
  }),
  defineMethod({
    name: 'cnb.addComment',
    callers: { phone: 'execution-host', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: CnbAddCommentParams,
    handler: async (params, { runtime }) => {
      const slug = await resolveCnbRepoSlug(runtime, params.repo)
      if (!slug) {
        return { ok: false as const, reason: 'repository-unavailable' }
      }
      return params.kind === 'issue'
        ? writeCnbIssue(slug, params.number, { action: 'comment', body: params.body })
        : writeCnbPull(slug, params.number, { action: 'comment', body: params.body })
    }
  }),
  defineMethod({
    name: 'cnb.updatePullState',
    callers: { phone: 'execution-host', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: CnbUpdatePullStateParams,
    handler: async (params, { runtime }) => {
      const slug = await resolveCnbRepoSlug(runtime, params.repo)
      if (!slug) {
        return { ok: false as const, reason: 'repository-unavailable' }
      }
      return writeCnbPull(slug, params.number, {
        action: 'update',
        state: params.state
      })
    }
  }),
  defineMethod({
    name: 'cnb.mergePull',
    callers: { phone: 'execution-host', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: CnbMergePullParams,
    handler: async (params, { runtime }) => {
      const slug = await resolveCnbRepoSlug(runtime, params.repo)
      if (!slug) {
        return { ok: false as const, reason: 'repository-unavailable' }
      }
      return writeCnbPull(slug, params.number, {
        action: 'merge',
        style: params.style,
        title: params.title ?? '',
        message: params.message ?? ''
      })
    }
  }),
  defineMethod({
    name: 'cnb.resolvePrBase',
    callers: { phone: 'execution-host', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: CnbResolvePrBaseParams,
    handler: async (params, { runtime }) =>
      resolveCnbPullStartPoint(runtime, {
        repoSelector: params.repo,
        prNumber: params.prNumber,
        headRefName: params.headRefName,
        baseRefName: params.baseRefName,
        wakeWslDistro: params.wakeWslDistro
      })
  })
]
