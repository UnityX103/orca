import * as z from 'zod'
import { salvagingArray } from '../../../../../src/shared/validation/zod-salvage'

export const cnbStatusSchema = z.object({
  source: z.enum(['none', 'stored', 'environment'])
})

export const cnbViewerSchema = z.union([
  z.object({
    ok: z.literal(true),
    username: z.string(),
    nickname: z.string().nullable().optional()
  }),
  z.object({
    ok: z.literal(false),
    reason: z.string()
  })
])

export const cnbRepoSlugSchema = z.object({
  slug: z.string().nullable()
})

const cnbLabelSchema = z.object({
  name: z.string(),
  color: z.string().nullable().optional()
})

const cnbReviewerSchema = z.object({
  login: z.string(),
  reviewState: z.string().nullable().optional()
})

const cnbCheckStateSchema = z.enum(['pending', 'success', 'failure', 'neutral'])
const cnbMergeableSchema = z.enum(['MERGEABLE', 'CONFLICTING', 'UNKNOWN'])
const cnbTaskStateSchema = z.enum(['open', 'closed', 'merged'])

export const cnbTaskRowSchema = z.object({
  repoId: z.string(),
  repoSlug: z.string(),
  number: z.number(),
  title: z.string(),
  url: z.string(),
  state: cnbTaskStateSchema,
  isDraft: z.boolean().optional().default(false),
  author: z.string().nullable().optional(),
  assignees: z.array(z.string()).optional().default([]),
  labels: z.array(cnbLabelSchema).optional().default([]),
  reviewers: z.array(cnbReviewerSchema).optional().default([]),
  checks: cnbCheckStateSchema.nullable().optional(),
  mergeable: cnbMergeableSchema.nullable().optional(),
  updatedAt: z.string().nullable().optional()
})

const cnbFailureEntrySchema = z.object({
  repoId: z.string(),
  repoSlug: z.string(),
  message: z.string()
})

export const cnbTaskListPageSchema = z.union([
  z.object({
    ok: z.literal(true),
    skippedNonCnb: z.boolean().optional(),
    items: salvagingArray(cnbTaskRowSchema),
    page: z.number(),
    hasNextPage: z.boolean(),
    pageCount: z.number().nullable().optional(),
    scope: z
      .object({
        scannedPages: z.number(),
        truncated: z.boolean()
      })
      .nullable()
      .optional(),
    failures: z.array(cnbFailureEntrySchema).optional().default([])
  }),
  z.object({
    ok: z.literal(false),
    reason: z.string()
  })
])

const cnbCommentSchema = z.object({
  id: z.string(),
  author: z.string(),
  body: z.string(),
  createdAt: z.string().nullable().optional()
})

const cnbChecksSummarySchema = z.object({
  total: z.number(),
  passed: z.number(),
  failed: z.number(),
  pending: z.number()
})

const cnbIssueDetailSchema = z.object({
  number: z.number(),
  title: z.string(),
  body: z.string(),
  state: z.enum(['open', 'closed']),
  author: z.string().nullable().optional(),
  assignees: z.array(z.string()).optional().default([]),
  labels: z.array(cnbLabelSchema).optional().default([]),
  comments: salvagingArray(cnbCommentSchema),
  url: z.string(),
  updatedAt: z.string().nullable().optional(),
  canEdit: z.boolean().optional()
})

export const cnbIssueDetailResultSchema = z.union([
  z.object({
    ok: z.literal(true),
    detail: cnbIssueDetailSchema
  }),
  z.object({
    ok: z.literal(false),
    reason: z.string()
  })
])

const cnbPullReviewSchema = z.object({
  id: z.string(),
  author: z.string(),
  state: z.string(),
  body: z.string()
})

const cnbPullFileSchema = z.object({
  path: z.string(),
  additions: z.number(),
  deletions: z.number(),
  patch: z.string().nullable().optional(),
  patchTruncated: z.boolean().optional()
})

const cnbPullDetailSchema = z.object({
  number: z.number(),
  title: z.string(),
  body: z.string(),
  state: cnbTaskStateSchema,
  isDraft: z.boolean().optional().default(false),
  author: z.string().nullable().optional(),
  headRef: z.string(),
  baseRef: z.string(),
  headSha: z.string().nullable().optional(),
  reviewers: z.array(cnbReviewerSchema).optional().default([]),
  labels: z.array(cnbLabelSchema).optional().default([]),
  checks: cnbCheckStateSchema.optional().default('neutral'),
  checksSummary: cnbChecksSummarySchema.nullable().optional(),
  mergeable: cnbMergeableSchema.optional().default('UNKNOWN'),
  comments: salvagingArray(cnbCommentSchema),
  reviews: salvagingArray(cnbPullReviewSchema),
  files: salvagingArray(cnbPullFileSchema),
  filesTruncated: z.boolean().optional(),
  url: z.string(),
  updatedAt: z.string().nullable().optional()
})

export const cnbPullDetailResultSchema = z.union([
  z.object({
    ok: z.literal(true),
    detail: cnbPullDetailSchema
  }),
  z.object({
    ok: z.literal(false),
    reason: z.string()
  })
])

export const cnbCreateIssueResultSchema = z.union([
  z.object({
    ok: z.literal(true),
    number: z.number().optional(),
    url: z.string().optional()
  }),
  z.object({
    ok: z.literal(false),
    reason: z.string()
  })
])

export const cnbWriteResultSchema = z.union([
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), reason: z.string() })
])

export const cnbPrBaseResultSchema = z.union([
  z.object({
    baseBranch: z.string(),
    compareBaseRef: z.string().optional(),
    pushTarget: z
      .object({
        remoteName: z.string(),
        branchName: z.string(),
        remoteUrl: z.string().optional()
      })
      .optional()
  }),
  z.object({
    error: z.string()
  })
])
