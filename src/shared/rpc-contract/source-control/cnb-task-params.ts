import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { requiredString } from '../rpc-param-primitives'

export const CnbEmptyParams = lazyZodSchema(() => z.object({}).optional().default({}))

export const CnbRepoSelector = lazyZodSchema(() =>
  z.object({
    repo: requiredString('Missing repo selector')
  })
)

export const CnbTaskFilters = lazyZodSchema(() =>
  z.object({
    state: z.enum(['open', 'closed', 'all']),
    keyword: z.string().max(200),
    authors: z.array(z.string().max(100)).max(16),
    assignees: z.array(z.string().max(100)).max(16),
    reviewers: z.array(z.string().max(100)).max(16),
    labels: z.array(z.string().max(200)).max(20)
  })
)

export const CnbListWorkItemsParams = lazyZodSchema(() =>
  CnbRepoSelector.extend({
    kind: z.enum(['issues', 'pull-requests']),
    filters: CnbTaskFilters,
    page: z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
  })
)

export const CnbWorkItemTargetParams = lazyZodSchema(() =>
  CnbRepoSelector.extend({
    number: z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
  })
)

export const CnbCreateIssueParams = lazyZodSchema(() =>
  CnbRepoSelector.extend({
    title: z.string().trim().min(1).max(256),
    body: z.string().max(100_000).optional(),
    labels: z.array(z.string().max(200)).max(20).optional(),
    assignees: z.array(z.string().max(100)).max(16).optional()
  })
)

export const CnbUpdateIssueStateParams = lazyZodSchema(() =>
  CnbWorkItemTargetParams.extend({
    state: z.enum(['open', 'closed']),
    stateReason: z.enum(['completed', 'not_planned']).optional()
  })
)

export const CnbAddCommentParams = lazyZodSchema(() =>
  CnbWorkItemTargetParams.extend({
    kind: z.enum(['issue', 'pr']),
    body: z.string().trim().min(1).max(65_536)
  })
)

export const CnbUpdatePullStateParams = lazyZodSchema(() =>
  CnbWorkItemTargetParams.extend({
    state: z.enum(['open', 'closed'])
  })
)

export const CnbMergePullParams = lazyZodSchema(() =>
  CnbWorkItemTargetParams.extend({
    style: z.enum(['merge', 'squash', 'rebase']),
    title: z.string().max(256).optional(),
    message: z.string().max(65_536).optional()
  })
)

export const CnbResolvePrBaseParams = lazyZodSchema(() =>
  CnbRepoSelector.extend({
    prNumber: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    headRefName: z.string().max(256).optional(),
    baseRefName: z.string().max(256).optional(),
    wakeWslDistro: z.boolean().optional()
  })
)
