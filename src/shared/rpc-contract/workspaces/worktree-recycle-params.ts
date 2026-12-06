import * as z from 'zod'
import { WORKTREE_RECYCLE_ESTIMATE_LIMIT } from '../../worktree/recycle/worktree-recycle-types'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalExecutionHostId } from './worktree-query-params'

export const WorktreeRecycle = lazyZodSchema(() =>
  z.object({
    worktreeId: z.string().min(1).max(8192),
    hostId: OptionalExecutionHostId,
    expectedInstanceId: z.string().min(1).max(128),
    approvedRuleHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    expectedRuleHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional()
  })
)

export const WorktreeRecyclePool = lazyZodSchema(() =>
  z.object({ repoId: z.string().min(1).max(256) })
)

const recyclePoolSelection = () =>
  z.object({ id: z.uuid(), generation: z.number().int().positive() })

export const WorktreeRecyclePoolStatus = lazyZodSchema(() =>
  WorktreeRecyclePool.extend({
    estimate: z.array(recyclePoolSelection()).max(WORKTREE_RECYCLE_ESTIMATE_LIMIT).optional()
  })
)

export const WorktreeRecycleEviction = lazyZodSchema(() =>
  WorktreeRecyclePool.extend({
    preview: z.string().min(1).max(256_000),
    selected: z.array(recyclePoolSelection()).min(1).max(1000)
  })
)

export const WorktreeRecycleRecovery = lazyZodSchema(() =>
  WorktreeRecyclePool.extend({ selection: recyclePoolSelection() })
)

export const WorktreeRecycleApproval = lazyZodSchema(() =>
  WorktreeRecyclePool.extend({ hash: z.string().regex(/^[0-9a-f]{64}$/) })
)
