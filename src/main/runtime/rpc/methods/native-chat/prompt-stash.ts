import { defineMethod } from '../../core'
import {
  PromptStashCreateParams,
  PromptStashDeleteScopeParams,
  PromptStashEntryActionParams,
  PromptStashImportParams,
  PromptStashListParams,
  PromptStashUpdateParams
} from '../../../../../shared/rpc-contract/native-chat/prompt-stash-params'
import { stripPromptStashWorktreeSelector } from '../../../../../shared/native-chat/prompt-stash/prompt-stash-types'
import {
  createPromptStashEntry,
  deletePromptStashEntry,
  deletePromptStashScope,
  importPromptStashScopes,
  listAllPromptStashes,
  listPromptStash,
  takePromptStashEntry,
  updatePromptStashEntry
} from '../../../../native-chat/prompt-stash/prompt-stash-store'

export const PROMPT_STASH_METHODS = [
  defineMethod({
    name: 'promptStash.list',
    callers: { phone: 'execution-host', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: PromptStashListParams,
    handler: async (params) => {
      if (params.worktree) {
        const workspaceId = stripPromptStashWorktreeSelector(params.worktree)
        const entries = await listPromptStash(workspaceId, params.executionHostId)
        return { workspaceId, entries }
      }
      const scopes = await listAllPromptStashes()
      return { scopes }
    }
  }),
  defineMethod({
    name: 'promptStash.create',
    callers: { phone: 'execution-host', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: PromptStashCreateParams,
    handler: async (params, { runtime }) => {
      const workspaceId = stripPromptStashWorktreeSelector(params.worktree)
      const result = await createPromptStashEntry({
        workspaceId,
        executionHostId: params.executionHostId,
        id: params.id,
        createdAt: params.createdAt,
        draft: params.draft,
        droppedAttachmentNames: params.droppedAttachmentNames,
        source: params.source
      })
      if (result.ok) {
        runtime.notifyPromptStashChanged(workspaceId)
      }
      return result
    }
  }),
  defineMethod({
    name: 'promptStash.update',
    callers: { phone: 'execution-host', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: PromptStashUpdateParams,
    handler: async (params, { runtime }) => {
      const workspaceId = stripPromptStashWorktreeSelector(params.worktree)
      const result = await updatePromptStashEntry({
        workspaceId,
        executionHostId: params.executionHostId,
        entryId: params.entryId,
        draft: params.draft,
        droppedAttachmentNames: params.droppedAttachmentNames
      })
      if (result.ok) {
        runtime.notifyPromptStashChanged(workspaceId)
      }
      return result
    }
  }),
  defineMethod({
    name: 'promptStash.take',
    callers: { phone: 'execution-host', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: PromptStashEntryActionParams,
    handler: async (params, { runtime }) => {
      const workspaceId = stripPromptStashWorktreeSelector(params.worktree)
      const result = await takePromptStashEntry({
        workspaceId,
        executionHostId: params.executionHostId,
        entryId: params.entryId
      })
      if (result.entry) {
        runtime.notifyPromptStashChanged(workspaceId)
      }
      return result
    }
  }),
  defineMethod({
    name: 'promptStash.delete',
    callers: { phone: 'execution-host', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: PromptStashEntryActionParams,
    handler: async (params, { runtime }) => {
      const workspaceId = stripPromptStashWorktreeSelector(params.worktree)
      const result = await deletePromptStashEntry({
        workspaceId,
        executionHostId: params.executionHostId,
        entryId: params.entryId
      })
      if (result.deleted) {
        runtime.notifyPromptStashChanged(workspaceId)
      }
      return result
    }
  }),
  defineMethod({
    name: 'promptStash.deleteScope',
    callers: { phone: 'execution-host', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: PromptStashDeleteScopeParams,
    handler: async (params, { runtime }) => {
      const workspaceId = stripPromptStashWorktreeSelector(params.worktree)
      const result = await deletePromptStashScope({
        workspaceId,
        executionHostId: params.executionHostId
      })
      if (result.deleted > 0) {
        runtime.notifyPromptStashChanged(workspaceId)
      }
      return result
    }
  }),
  defineMethod({
    name: 'promptStash.import',
    callers: { phone: 'execution-host', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: PromptStashImportParams,
    handler: async (params, { runtime }) => {
      const result = await importPromptStashScopes(params.scopes)
      if (result.imported > 0) {
        runtime.notifyPromptStashChanged()
      }
      return result
    }
  })
]
