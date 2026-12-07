import { SHARE_BY_SESSION } from '../../../../../../shared/bots/bot-share-rpc-methods'
// Resolve readVisual roots from host records; clients supply a session id plus either a bare scratch name or an
// absolute path a Codex reference named, confined to the session's workspace or scratch folder.
// Older hosts lack the method (mobile may see forbidden); clients show unavailable.

import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  ReadVisualImageParams,
  ReadVisualParams,
  type AgentSessionReadVisualImageResult,
  type AgentSessionReadVisualResult
} from '../../../../../../shared/rpc-contract/structured-agent-session/agent-session-visual-params'
import { remoteRpcContentBudget } from '../../../../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import { nativeChatScratchFolderFor } from '../../../../../native-chat/conversation-files/native-chat-scratch-folder'
import { readNativeChatVisualFile } from '../../../../../native-chat/conversation-files/native-chat-visual-file-read'
import { readNativeChatVisualImageFile } from '../../../../../native-chat/conversation-files/native-chat-visual-image-read'
import { getProfileUserDataPath } from '../../../../../orca-profiles/profile-storage-paths'
import { defineMethod, type RpcContext } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'
import { resolveChatScratchSelectorFolder } from '../../../../files/chat-scratch-file-root'

// Room in a reply for its fields besides the image's base64.
const IMAGE_REPLY_FIELDS_BYTES = 512

async function visualRoots(
  ctx: RpcContext,
  sessionId: string,
  readWorkspace = false
): Promise<
  | { scratchFolder: string; workspaceRoot?: string }
  | { ok: false; error: 'session_not_found' | 'unsupported_location' }
> {
  const host = await requireInstalledStructuredHost(ctx)
  const record = host.deps.store.getConversation(sessionId)
  if (!record) {
    return { ok: false, error: 'session_not_found' }
  }
  // Only host-local structured sessions have scratch folders this process can read.
  if (record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID || record.location.wslDistro) {
    return { ok: false, error: 'unsupported_location' }
  }
  return {
    scratchFolder: nativeChatScratchFolderFor(getProfileUserDataPath(), sessionId),
    workspaceRoot: readWorkspace
      ? await host.deps.resolveWorkspacePath?.(record.location.workspaceId)
      : undefined
  }
}

export const STRUCTURED_AGENT_SESSION_VISUAL_METHODS = [
  defineMethod({
    name: 'agentSession.readVisual',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    params: ReadVisualParams,
    handler: async (params, ctx): Promise<AgentSessionReadVisualResult> => {
      const roots = await visualRoots(
        ctx,
        params.sessionId,
        params.path !== undefined &&
          (ctx.callerScope?.kind !== 'bot-share' || ctx.callerScope.workspaceTier)
      )
      return 'scratchFolder' in roots ? readNativeChatVisualFile({ ...params, ...roots }) : roots
    }
  }),
  defineMethod({
    name: 'agentSession.readVisualImage',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    params: ReadVisualImageParams,
    handler: async (params, ctx): Promise<AgentSessionReadVisualImageResult> => {
      let folder: string | null
      if (params.sessionId) {
        const roots = await visualRoots(ctx, params.sessionId)
        if (!('scratchFolder' in roots)) {
          return roots
        }
        folder = roots.scratchFolder
      } else {
        folder = await resolveChatScratchSelectorFolder(params.scratchFolder ?? '')
        if (!folder) {
          return { ok: false, error: 'session_not_found' }
        }
      }
      // Remote replies are capped, so large images go in pages; local callers take one.
      const budget =
        ctx.clientKind && ctx.requestId ? remoteRpcContentBudget(ctx.requestId) : undefined
      return readNativeChatVisualImageFile({
        ...params,
        folder,
        store: ctx.runtime.requireStore(),
        // A published copy, or a chats-only teammate, gets the chat's own folder, never other host files.
        scratchOnly:
          params.sharedCopy === true ||
          (ctx.callerScope?.kind === 'bot-share' && !ctx.callerScope.workspaceTier),
        windowBytes:
          budget === undefined ? undefined : Math.floor((budget - IMAGE_REPLY_FIELDS_BYTES) / 4) * 3
      })
    }
  })
]
