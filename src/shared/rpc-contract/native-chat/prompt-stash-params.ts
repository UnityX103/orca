import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  MAX_NATIVE_CHAT_STASH_ENTRIES,
  MAX_PROMPT_STASH_TEXT_CHARS
} from '../../native-chat/prompt-stash/prompt-stash-types'

const promptStashImageSchema = () =>
  z.object({
    id: z.string().min(1).max(256),
    path: z.string().max(4096),
    connectionId: z.string().min(1).max(256).optional(),
    unavailableName: z.string().min(1).max(1024).optional()
  })

const promptStashSourceSchema = () =>
  z.object({
    kind: z.enum(['composer', 'video-notes']),
    mediaPath: z.string().min(1).max(4096).optional(),
    mediaName: z.string().min(1).max(1024).optional(),
    noteCount: z.number().int().nonnegative().max(1000).optional()
  })

const promptStashDraftSchema = () =>
  z.object({
    text: z.string().max(MAX_PROMPT_STASH_TEXT_CHARS),
    document: z.record(z.string(), z.unknown()).optional(),
    pastedTextFiles: z.record(z.string(), z.string().max(4096)).optional(),
    pastedTextUnavailable: z.record(z.string(), z.string().max(1024)).optional(),
    images: z.array(promptStashImageSchema()).max(32)
  })

const promptStashEntryInputSchema = () =>
  z.object({
    id: z.string().min(1).max(256),
    createdAt: z.number().finite(),
    updatedAt: z.number().finite().optional(),
    draft: promptStashDraftSchema(),
    droppedAttachmentNames: z.array(z.string().min(1).max(1024)).max(64).optional(),
    source: promptStashSourceSchema().optional()
  })

export const PromptStashListParams = lazyZodSchema(() =>
  z.object({
    worktree: z.string().min(1).max(4096).optional(),
    executionHostId: z.string().min(1).max(256).optional()
  })
)

export const PromptStashCreateParams = lazyZodSchema(() =>
  z.object({
    worktree: z.string().min(1).max(4096),
    executionHostId: z.string().min(1).max(256).optional(),
    id: z.string().min(1).max(256).optional(),
    createdAt: z.number().finite().optional(),
    draft: promptStashDraftSchema(),
    droppedAttachmentNames: z.array(z.string().min(1).max(1024)).max(64).optional(),
    source: promptStashSourceSchema().optional()
  })
)

export const PromptStashUpdateParams = lazyZodSchema(() =>
  z.object({
    worktree: z.string().min(1).max(4096),
    executionHostId: z.string().min(1).max(256).optional(),
    entryId: z.string().min(1).max(256),
    draft: promptStashDraftSchema(),
    droppedAttachmentNames: z.array(z.string().min(1).max(1024)).max(64).optional()
  })
)

export const PromptStashEntryActionParams = lazyZodSchema(() =>
  z.object({
    worktree: z.string().min(1).max(4096),
    executionHostId: z.string().min(1).max(256).optional(),
    entryId: z.string().min(1).max(256)
  })
)

export const PromptStashDeleteScopeParams = lazyZodSchema(() =>
  z.object({
    worktree: z.string().min(1).max(4096),
    executionHostId: z.string().min(1).max(256).optional()
  })
)

export const PromptStashImportParams = lazyZodSchema(() =>
  z.object({
    scopes: z
      .array(
        z.object({
          workspaceId: z.string().min(1).max(4096),
          executionHostId: z.string().min(1).max(256).optional(),
          entries: z.array(promptStashEntryInputSchema()).max(MAX_NATIVE_CHAT_STASH_ENTRIES)
        })
      )
      .max(500)
  })
)
