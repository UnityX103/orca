// Translates legacy mobile-shell virtual share paths (__orca_terminal_artifact__/ and
// __orca_chat_attachment__/) into standard remote RPCs when relaying to paired execution hosts,
// so already-installed mobile shells can save files from older remote hosts without updating them.
import { createHash } from 'node:crypto'
import { MAX_FILE_RANGE_READ_BYTES } from '../../../../shared/file-content/file-range-read'
import {
  parseChatAttachmentShareRelativePath,
  parseTerminalArtifactShareRelativePath
} from '../../../../shared/native-chat/attachments/chat-attachment-file-share-ref'
import type { RpcRequest } from '../core'

export type RelayedReplyResultRewriter = (
  result: Record<string, unknown>
) => Record<string, unknown> | null

export type TranslatedRelayedMobileFileRequest = {
  request: RpcRequest
  rawMessage: string
  rewriteResult?: RelayedReplyResultRewriter
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function snapshotToStableMtime(snapshot: unknown): number {
  if (typeof snapshot !== 'string' || !snapshot) {
    return 0
  }
  // Produce a deterministic positive safe integer so downloadMobileFileMedia detects mid-download edits.
  const digest = createHash('sha256').update(snapshot).digest()
  return digest.readUIntBE(0, 6)
}

function rewriteRawFrame(
  rawMessage: string,
  method: string,
  params: Record<string, unknown>
): string {
  const parsed: unknown = JSON.parse(rawMessage)
  if (!isRecord(parsed)) {
    return rawMessage
  }
  return JSON.stringify({ ...parsed, method, params })
}

function rewriteAttachmentStatReply(
  result: Record<string, unknown>
): Record<string, unknown> | null {
  if (typeof result.size !== 'number' || !Number.isSafeInteger(result.size) || result.size < 0) {
    return null
  }
  return {
    size: result.size,
    isDirectory: false,
    mtime: snapshotToStableMtime(result.snapshot)
  }
}

function rewriteAttachmentChunkReply(
  result: Record<string, unknown>
): Record<string, unknown> | null {
  if (
    typeof result.contentBase64 !== 'string' ||
    typeof result.bytesRead !== 'number' ||
    typeof result.eof !== 'boolean'
  ) {
    return null
  }
  return {
    contentBase64: result.contentBase64,
    bytesRead: result.bytesRead,
    eof: result.eof,
    ...(typeof result.size === 'number' ? { size: result.size } : {}),
    mtime: snapshotToStableMtime(result.snapshot)
  }
}

export function translateRelayedMobileVirtualFileRequest(
  request: RpcRequest,
  rawMessage: string
): TranslatedRelayedMobileFileRequest {
  if (request.method !== 'files.stat' && request.method !== 'files.readChunk') {
    return { request, rawMessage }
  }
  const params = request.params
  if (!isRecord(params) || typeof params.relativePath !== 'string') {
    return { request, rawMessage }
  }

  const artifact = parseTerminalArtifactShareRelativePath(params.relativePath)
  if (artifact && typeof params.worktree === 'string' && params.worktree.length > 0) {
    if (request.method === 'files.stat') {
      const nextParams = {
        worktree: params.worktree,
        grantId: artifact.grantId,
        absolutePath: artifact.absolutePath
      }
      return {
        request: { ...request, method: 'files.statTerminalArtifact', params: nextParams },
        rawMessage: rewriteRawFrame(rawMessage, 'files.statTerminalArtifact', nextParams)
      }
    }
    if (typeof params.offset === 'number' && typeof params.length === 'number') {
      const nextParams = {
        worktree: params.worktree,
        grantId: artifact.grantId,
        absolutePath: artifact.absolutePath,
        offset: params.offset,
        length: params.length
      }
      return {
        request: { ...request, method: 'files.readTerminalArtifactChunk', params: nextParams },
        rawMessage: rewriteRawFrame(rawMessage, 'files.readTerminalArtifactChunk', nextParams)
      }
    }
    return { request, rawMessage }
  }

  const attachment = parseChatAttachmentShareRelativePath(params.relativePath)
  if (attachment?.attachmentPath) {
    if (request.method === 'files.stat') {
      const nextParams = {
        path: attachment.attachmentPath,
        offset: 0,
        length: 1
      }
      return {
        request: { ...request, method: 'agentSessionAttachment.readTextChunk', params: nextParams },
        rawMessage: rewriteRawFrame(rawMessage, 'agentSessionAttachment.readTextChunk', nextParams),
        rewriteResult: rewriteAttachmentStatReply
      }
    }
    if (
      typeof params.offset === 'number' &&
      typeof params.length === 'number' &&
      params.length > 0
    ) {
      // agentSessionAttachment.readTextChunk caps reads at 256 KiB; mobile media downloader advances by bytesRead.
      const nextParams = {
        path: attachment.attachmentPath,
        offset: params.offset,
        length: Math.min(params.length, MAX_FILE_RANGE_READ_BYTES)
      }
      return {
        request: { ...request, method: 'agentSessionAttachment.readTextChunk', params: nextParams },
        rawMessage: rewriteRawFrame(rawMessage, 'agentSessionAttachment.readTextChunk', nextParams),
        rewriteResult: rewriteAttachmentChunkReply
      }
    }
  }

  return { request, rawMessage }
}
