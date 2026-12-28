import * as z from 'zod'
import {
  AGENT_SESSION_ATTACHMENT_CHUNK_BYTES,
  agentSessionAttachmentAppends,
  agentSessionAttachmentUploadDestination,
  base64DecodedByteLength,
  type AgentSessionAttachmentUploadCommitResult
} from '../../../../src/shared/agent-session/agent-session-attachments'
import { BRIDGE_MEDIA_READ_MAX_BYTES } from '../../mobile-web-shell/bridge/native-capabilities/bridge-media-verbs'
import type { StagedMobileFile } from '../../platform/media-picking/media-picker-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'

// One shell read matches one host append chunk, so base64 streams without re-encoding or buffering whole files.
const STAGED_ATTACHMENT_CHUNK_BYTES = Math.min(
  BRIDGE_MEDIA_READ_MAX_BYTES,
  AGENT_SESSION_ATTACHMENT_CHUNK_BYTES
)

const storedAttachmentSchema = z.looseObject({
  path: z.string(),
  name: z.string(),
  byteLength: z.number()
})

const uploadSlotSchema = z.looseObject({
  uploadId: z.string(),
  committed: storedAttachmentSchema.optional()
})

const attachmentUploadStart = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agent-session-attachment.upload-start',
    method: 'agentSessionAttachment.uploadStart',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('agent-session-attachment-upload-slot', uploadSlotSchema)
  })
)

const attachmentUploadAppend = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agent-session-attachment.upload-append',
    method: 'agentSessionAttachment.uploadAppend',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('agent-session-attachment-chunk-appended', z.unknown())
  })
)

const attachmentUploadCommit = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agent-session-attachment.upload-commit',
    method: 'agentSessionAttachment.uploadCommit',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('agent-session-attachment-stored', storedAttachmentSchema)
  })
)

/** Its own outcome is discarded: the failure that brought the caller here is the one to report. */
const attachmentUploadAbort = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agent-session-attachment.upload-abort-or-skip',
    method: 'agentSessionAttachment.uploadAbort',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('agent-session-attachment-upload-aborted', z.unknown())
  })
)

type MobileAgentSessionAttachmentRpcSender = Parameters<typeof attachmentUploadStart.request>[0]

export async function uploadMobileAgentSessionAttachment(
  client: MobileAgentSessionAttachmentRpcSender,
  args: { sessionId: string; name: string; base64: string; pasteId?: string },
  onAbortFailure?: (abort: () => Promise<unknown>) => void
): Promise<AgentSessionAttachmentUploadCommitResult> {
  // Phone pastes share a reconnect budget outside the individual requests.
  const options = args.pasteId ? { failWhenDisconnected: true } : undefined
  const { uploadId, committed } = attachmentUploadStart.interpret(
    await attachmentUploadStart.request(
      client,
      {
        ...agentSessionAttachmentUploadDestination(args.sessionId),
        ...(args.pasteId ? { pasteId: args.pasteId } : {}),
        name: args.name,
        byteLength: base64DecodedByteLength(args.base64)
      },
      options
    )
  )
  if (args.pasteId && committed) {
    return committed
  }
  try {
    for (const chunk of agentSessionAttachmentAppends(args.base64)) {
      attachmentUploadAppend.interpret(
        await attachmentUploadAppend.request(client, { uploadId, ...chunk }, options)
      )
    }
    return attachmentUploadCommit.interpret(
      await attachmentUploadCommit.request(client, { uploadId }, options)
    )
  } catch (error) {
    const abort = () => attachmentUploadAbort.request(client, { uploadId }, options)
    await abort().catch(() => onAbortFailure?.(abort))
    throw error
  }
}

/** Streams a staged file or video to the host attachment store one chunk at a time. */
export async function uploadStagedMobileAgentSessionAttachment(
  client: MobileAgentSessionAttachmentRpcSender,
  args: { sessionId: string; file: StagedMobileFile }
): Promise<AgentSessionAttachmentUploadCommitResult> {
  const { file } = args
  const { uploadId } = attachmentUploadStart.interpret(
    await attachmentUploadStart.request(client, {
      ...agentSessionAttachmentUploadDestination(args.sessionId),
      name: file.name,
      byteLength: file.byteLength
    })
  )
  try {
    let offset = 0
    for (;;) {
      const length = Math.max(1, Math.min(STAGED_ATTACHMENT_CHUNK_BYTES, file.byteLength - offset))
      const chunk = await file.read(offset, length)
      const bytes = base64DecodedByteLength(chunk.base64)
      if (bytes > 0 || (offset === 0 && chunk.eof)) {
        attachmentUploadAppend.interpret(
          await attachmentUploadAppend.request(client, {
            uploadId,
            offset,
            contentBase64: chunk.base64
          })
        )
        offset += bytes
      }
      if (chunk.eof) {
        break
      }
      if (bytes === 0) {
        throw new Error('The phone stopped reading the file before it ended')
      }
    }
    if (offset !== file.byteLength) {
      throw new Error('The file changed on the phone while it was uploading')
    }
    return attachmentUploadCommit.interpret(
      await attachmentUploadCommit.request(client, { uploadId })
    )
  } catch (error) {
    await attachmentUploadAbort.request(client, { uploadId }).catch(() => {})
    throw error
  }
}
