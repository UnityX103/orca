// Resolves virtual attachment/terminal-artifact share paths sent through files.stat / files.readChunk
// by older mobile shells whose native.file.share only accepts worktreeId + relativePath.
// Enforces the exact same attachment-store confinement and terminal-artifact grant checks.
import { join } from 'node:path'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../../../shared/agent-session/agent-session-attachments'
import { openAuthorizedDocPreviewTarget } from '../../../../../shared/document-preview/doc-preview-file-access'
import {
  parseChatAttachmentShareRelativePath,
  parseTerminalArtifactShareRelativePath
} from '../../../../../shared/native-chat/attachments/chat-attachment-file-share-ref'
import { remoteRpcResultExceedsContentBudget } from '../../../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import { folderConfinedTeammateOf } from '../../../../bots/team-share/teammate-workspace-view'
import { readFileHandleRange } from '../../../../filesystem/local-file-io/local-file-range-read'
import { parseAgentSessionAttachmentStorePath } from '../../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { getAgentSessionAttachmentStore } from '../../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { RpcContext } from '../../core'
import { requireInstalledStructuredHost } from '../structured-sessions/creation/structured-agent-session-gate'
import { remoteFileContentBudget } from './files-remote-content-budget'

async function openCommittedChatAttachment(uploadId: string, name: string, context: RpcContext) {
  await requireInstalledStructuredHost(context)
  const store = getAgentSessionAttachmentStore()
  if (!store) {
    throw new Error('Chat attachments are not available on this host')
  }
  const filePath = join(store.rootDir, uploadId, name)
  if (!parseAgentSessionAttachmentStorePath(store.rootDir, filePath)) {
    throw new Error('Not a committed chat attachment')
  }
  await store.whenWritten(filePath)
  return openAuthorizedDocPreviewTarget({
    boundaryPath: store.rootDir,
    entryPath: filePath,
    targetPath: filePath,
    implicitRootPath: null,
    authorizedRootPaths: []
  })
}

export async function statFileOrVirtualShareTarget(
  params: { worktree: string; relativePath: string },
  context: RpcContext,
  options: { allowProjectFolderLinks: boolean }
) {
  if (folderConfinedTeammateOf(context) === null) {
    const attachment = parseChatAttachmentShareRelativePath(params.relativePath)
    if (attachment) {
      const { handle } = await openCommittedChatAttachment(
        attachment.uploadId,
        attachment.name,
        context
      )
      try {
        const fileStat = await handle.stat()
        if (!fileStat.isFile() || fileStat.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
          throw new Error('Attachment is unavailable or exceeds the size limit')
        }
        return {
          size: fileStat.size,
          isDirectory: false,
          mtime: fileStat.mtimeMs,
          mode: fileStat.mode,
          ctime: fileStat.ctimeMs
        }
      } finally {
        await handle.close()
      }
    }
    const artifact = parseTerminalArtifactShareRelativePath(params.relativePath)
    if (artifact) {
      return context.runtime.statTerminalArtifact(
        params.worktree,
        artifact.grantId,
        artifact.absolutePath,
        context.clientId
      )
    }
  }
  return context.runtime.statRuntimeFile(params.worktree, params.relativePath, options)
}

export async function readFileOrVirtualShareChunk(
  params: { worktree: string; relativePath: string; offset: number; length: number },
  context: RpcContext,
  options: { allowProjectFolderLinks: boolean }
) {
  if (folderConfinedTeammateOf(context) === null) {
    const attachment = parseChatAttachmentShareRelativePath(params.relativePath)
    if (attachment) {
      const { handle } = await openCommittedChatAttachment(
        attachment.uploadId,
        attachment.name,
        context
      )
      try {
        const fileStat = await handle.stat()
        if (!fileStat.isFile() || fileStat.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
          throw new Error('Attachment is unavailable or exceeds the size limit')
        }
        const page = await readFileHandleRange(handle, fileStat.size, params.offset, params.length)
        const reply = {
          ...page,
          size: fileStat.size,
          mtime: fileStat.mtimeMs,
          ctime: fileStat.ctimeMs
        }
        const maxContentBytes = remoteFileContentBudget(context.clientKind, context.requestId)
        if (
          maxContentBytes !== undefined &&
          remoteRpcResultExceedsContentBudget(reply, maxContentBytes, ['contentBase64'])
        ) {
          throw new Error('Attachment reply is too large. Try again with a smaller chunk.')
        }
        return reply
      } finally {
        await handle.close()
      }
    }
    const artifact = parseTerminalArtifactShareRelativePath(params.relativePath)
    if (artifact) {
      return context.runtime.readTerminalArtifactChunk(
        params.worktree,
        artifact.grantId,
        artifact.absolutePath,
        params.offset,
        params.length,
        context.clientId
      )
    }
  }
  return context.runtime.readFileExplorerChunk(
    params.worktree,
    params.relativePath,
    params.offset,
    params.length,
    options
  )
}
