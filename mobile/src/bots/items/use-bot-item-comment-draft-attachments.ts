import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useBotDraftImages } from '../core/use-bot-draft-images'
import { useMobileNativeChatFileAttachments } from '../../session/native-chat/composer/attachments/use-mobile-native-chat-file-attachments'
import {
  nativeChatTextWithFileReferences,
  type PendingNativeChatFile
} from '../../session/native-chat/composer/attachments/mobile-native-chat-file-attachment'

/** Combines photo + staged file/video draft attachments for a bot item comment box. */
export function useBotItemCommentDraftAttachments(args: {
  client: RpcClient | null
  draftKey: string
  attachTo: string | null
  online: boolean
  editText: (change: (text: string) => string) => void
  showToast: (message: string) => void
}) {
  const { client, draftKey, attachTo, online, editText, showToast } = args
  const photos = useBotDraftImages({
    client,
    draftKey,
    sessionId: attachTo,
    editText,
    showToast
  })
  const files = useMobileNativeChatFileAttachments({
    client,
    sessionId: attachTo,
    scopeKey: draftKey,
    enabled: online && Boolean(attachTo),
    showToast
  })

  const readyFiles = (): (PendingNativeChatFile & { path: string })[] =>
    files.files.filter(
      (file): file is PendingNativeChatFile & { path: string } => file.path !== null
    )

  return {
    images: photos.images,
    files: files.files,
    hasAny: photos.images.length > 0 || files.files.length > 0,
    uploading: photos.uploading || files.uploading,
    attachPhotos: () => void photos.attach(),
    attachVideos: () => void files.attachVideos(),
    attachFiles: () => void files.attachFiles(),
    removeImage: photos.remove,
    removeFile: (id: string) => files.removeFiles([id]),
    prepareSend: (trimmedText: string) => {
      const sentFiles = readyFiles()
      return {
        wireText: nativeChatTextWithFileReferences(trimmedText, sentFiles),
        imagePaths: photos.images.map((image) => image.path),
        clear: () => {
          photos.clearSent(photos.images.map((image) => image.id))
          files.removeFiles(sentFiles.map((file) => file.id))
        }
      }
    }
  }
}
