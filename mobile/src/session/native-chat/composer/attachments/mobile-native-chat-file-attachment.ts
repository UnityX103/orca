import { formatNativeChatFileReference } from '../../../../../../src/shared/native-chat/input/composer/agent-image-paste'
import { chatTextAttachmentName } from '../../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { translate } from '../../../../i18n/mobile-i18n'
import { BRIDGE_MEDIA_MAX_LIVE_HANDLES } from '../../../../mobile-web-shell/bridge/native-capabilities/bridge-media-verbs'
import {
  ImageLibraryPermissionError,
  MOBILE_PICKED_FILE_MAX_BYTES,
  MobileFileTooLargeError,
  MobilePickedFilesBusyError,
  type PickedMobileFile,
  type StagedMobileFile
} from '../../../../platform/media-picking/media-picker-contract'
import type { AgentSessionAttachmentUploadCommitResult } from '../../../../../../src/shared/agent-session/agent-session-attachments'

const STAGED_KEEP_ALIVE_MS = 60_000

export type PendingNativeChatFile = {
  readonly id: string
  readonly name: string
  readonly mime: string
  readonly byteLength: number
  readonly path: string | null
}

export function nativeChatTextWithFileReferences(
  text: string,
  files: readonly { readonly path: string }[]
): string {
  if (files.length === 0) {
    return text
  }
  const joined = files.map((file) => formatNativeChatFileReference(file.path)).join(' ')
  return text.trim().length === 0 ? joined : `${text.trimEnd()}\n${joined}`
}

function nativeChatFileAttachFailureMessage(error: unknown, fileName?: string): string {
  if (error instanceof MobileFileTooLargeError) {
    return translate('chat.fileAttachment.overLimit', '{{fileName}} is over {{max}} MB', {
      fileName: error.fileName ?? translate('chat.fileAttachment.thatFile', 'That file'),
      max: Math.floor(MOBILE_PICKED_FILE_MAX_BYTES / (1024 * 1024))
    })
  }
  if (error instanceof ImageLibraryPermissionError) {
    return translate('chat.useImageUpload.permissionDenied', 'Photo permission denied')
  }
  if (error instanceof MobilePickedFilesBusyError) {
    return translate(
      'files.fileExplorerUpload.busy',
      'You can upload up to {{max}} files at a time.',
      { max: BRIDGE_MEDIA_MAX_LIVE_HANDLES }
    )
  }
  return fileName
    ? translate('chat.fileAttachment.uploadFailed', "Couldn't upload {{name}}", {
        name: chatTextAttachmentName(fileName)
      })
    : translate('chat.fileAttachment.attachFailed', "Couldn't attach that file")
}

// Keep successfully uploaded files when a later pick/upload fails; only the failing chip is removed.
export async function uploadPickedNativeChatFiles(args: {
  canContinue?: () => boolean
  picked: AsyncIterable<PickedMobileFile>
  upload: (file: PickedMobileFile) => Promise<AgentSessionAttachmentUploadCommitResult>
  nextId: () => string
  onPicked: (file: PendingNativeChatFile) => void
  onStored: (id: string, stored: AgentSessionAttachmentUploadCommitResult) => void
  onFailed: (id: string) => void
  onError: (message: string) => void
}): Promise<void> {
  try {
    if (args.canContinue?.() === false) {
      return
    }
    for await (const file of args.picked) {
      if (args.canContinue?.() === false) {
        break
      }
      const id = args.nextId()
      args.onPicked({
        id,
        name: file.name,
        mime: file.mime,
        byteLength: file.byteLength,
        path: null
      })
      try {
        args.onStored(id, await args.upload(file))
      } catch (error) {
        args.onFailed(id)
        args.onError(nativeChatFileAttachFailureMessage(error, file.name))
      }
      if (args.canContinue?.() === false) {
        break
      }
    }
  } catch (error) {
    args.onError(nativeChatFileAttachFailureMessage(error))
  }
}

/** Streams staged files/videos one by one, keeping queued handles alive and releasing every handle. */
export async function uploadStagedNativeChatFiles(args: {
  canContinue?: () => boolean
  pick: () => Promise<readonly StagedMobileFile[]>
  upload: (file: StagedMobileFile) => Promise<AgentSessionAttachmentUploadCommitResult>
  nextId: () => string
  onPicked: (file: PendingNativeChatFile) => void
  onStored: (id: string, stored: AgentSessionAttachmentUploadCommitResult) => void
  onFailed: (id: string) => void
  onError: (message: string) => void
}): Promise<void> {
  let remaining: StagedMobileFile[] = []
  let keepAliveTimer: ReturnType<typeof setInterval> | null = null
  try {
    if (args.canContinue?.() === false) {
      return
    }
    remaining = [...(await args.pick())]
    if (remaining.length > 1) {
      keepAliveTimer = setInterval(() => {
        for (const waiting of remaining.slice(1)) {
          void waiting.keepAlive().catch(() => {})
        }
      }, STAGED_KEEP_ALIVE_MS)
    }
    while (remaining.length > 0) {
      if (args.canContinue?.() === false) {
        break
      }
      const file = remaining[0]!
      const id = args.nextId()
      args.onPicked({
        id,
        name: file.name,
        mime: file.mime,
        byteLength: file.byteLength,
        path: null
      })
      try {
        args.onStored(id, await args.upload(file))
      } catch (error) {
        args.onFailed(id)
        args.onError(nativeChatFileAttachFailureMessage(error, file.name))
      } finally {
        remaining.shift()
        await file.release().catch(() => {})
      }
      if (args.canContinue?.() === false) {
        break
      }
    }
  } catch (error) {
    args.onError(nativeChatFileAttachFailureMessage(error))
  } finally {
    if (keepAliveTimer !== null) {
      clearInterval(keepAliveTimer)
    }
    for (const file of remaining) {
      await file.release().catch(() => {})
    }
  }
}
