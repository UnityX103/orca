import * as z from 'zod'
import { WORKTREE_RECYCLE_ESTIMATE_LIMIT } from '../../worktree/recycle/worktree-recycle-types'
import {
  WORKTREE_RECYCLE_APPROVAL_TOKEN_PATTERN,
  WORKTREE_RECYCLE_MAX_OCCUPYING_PROCESSES
} from '../../worktree/recycle/worktree-recycle-occupancy'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalExecutionHostId } from './worktree-query-params'

const worktreeRecycleOccupyingProcessTarget = () =>
  z.object({
    pid: z.number().int().positive(),
    name: z.string().min(1).max(256)
  })

const worktreeRecycleTerminateOccupancyApproval = () =>
  z.object({
    token: z.string().regex(WORKTREE_RECYCLE_APPROVAL_TOKEN_PATTERN),
    processes: z
      .array(worktreeRecycleOccupyingProcessTarget())
      .min(1)
      .max(WORKTREE_RECYCLE_MAX_OCCUPYING_PROCESSES)
  })

export const WorktreeRecycle = lazyZodSchema(() =>
  z.object({
    worktreeId: z.string().min(1).max(8192),
    hostId: OptionalExecutionHostId,
    expectedInstanceId: z.string().min(1).max(128),
    approvedRuleHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    expectedRuleHash: z.string().regex(/^[0-9a-f]{64}$/),
    terminateOccupancyApproval: worktreeRecycleTerminateOccupancyApproval().optional()
  })
)

export const WorktreeRecyclePool = lazyZodSchema(() =>
  z.object({ repoId: z.string().min(1).max(256) })
)

const recyclePoolSelection = () =>
  z.object({
    poolKey: z.string().min(1).max(128).optional(),
    id: z.uuid(),
    generation: z.number().int().positive()
  })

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

const prepareEjectSelection = () =>
  z.object({
    worktreeId: z.string().min(1).max(8192),
    action: z.enum(['keep-offline', 'mark-done-recycle', 'commit-and-push']),
    commitMessage: z.string().min(1).max(8192).optional(),
    approvedRuleHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    expectedRuleHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    retryPushOnly: z.boolean().optional(),
    confirmUnsavedBuffers: z.boolean().optional()
  })

export const WorktreePrepareEject = lazyZodSchema(() =>
  z.discriminatedUnion('mode', [
    z.object({
      mode: z.literal('preview'),
      repoId: z.string().min(1).max(256),
      callerCwd: z.string().min(1).max(8192).optional()
    }),
    z.object({
      mode: z.literal('apply'),
      repoId: z.string().min(1).max(256),
      planId: z.string().min(1).max(128),
      token: z.string().min(16).max(256),
      callerCwd: z.string().min(1).max(8192).optional(),
      selections: z.array(prepareEjectSelection()).max(500),
      confirmedUnsavedBuffers: z.boolean().optional()
    }),
    z.object({
      mode: z.literal('cancel'),
      repoId: z.string().min(1).max(256),
      planId: z.string().min(1).max(128)
    })
  ])
)
