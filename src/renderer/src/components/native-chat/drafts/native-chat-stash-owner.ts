import { useMemo } from 'react'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { workspaceOwnerKeys } from '../../../lib/workspace/ownership/worktree-runtime-owner-state'
import {
  resolveNativeChatDraftOwner,
  type NativeChatDraftOwnerState
} from './native-chat-draft-owner'
import { resolveWorktreeOperationRoute } from '../../../lib/workspace/ownership/worktree-operation-route'
import type { NativeChatStashScope } from './native-chat-prompt-stash-storage'

/** The workspace whose chats share a stash, from the draft's owner or the structured transport's worktree. */
export function resolveNativeChatStashScope(
  state: NativeChatDraftOwnerState,
  draftScopeKey: string,
  fallbackWorkspaceId?: string
): NativeChatStashScope | null {
  const owner = resolveNativeChatDraftOwner(state, draftScopeKey)
  if (owner) {
    return { workspaceId: owner.workspaceId, executionHostId: owner.executionHostId }
  }
  if (!fallbackWorkspaceId) {
    return null
  }
  const route = resolveWorktreeOperationRoute(state, fallbackWorkspaceId)
  return route && route.executionHostId
    ? { workspaceId: fallbackWorkspaceId, executionHostId: route.executionHostId }
    : null
}

export function useNativeChatStashScope(
  draftScopeKey: string,
  fallbackWorkspaceId?: string
): NativeChatStashScope | null {
  const scopeKey = useAppStoreFields(
    [...workspaceOwnerKeys, 'tabsByWorktree', 'unifiedTabsByWorktree'],
    (state) => {
      const resolved = resolveNativeChatStashScope(
        state,
        draftScopeKey,
        fallbackWorkspaceId ?? state.activeWorktreeId ?? undefined
      )
      return resolved ? `${resolved.executionHostId}\0${resolved.workspaceId}` : null
    }
  )
  return useMemo<NativeChatStashScope | null>(() => {
    if (!scopeKey) {
      return null
    }
    const split = scopeKey.indexOf('\0')
    const executionHostId = parseExecutionHostId(scopeKey.slice(0, split))?.id
    return executionHostId ? { executionHostId, workspaceId: scopeKey.slice(split + 1) } : null
  }, [scopeKey])
}
