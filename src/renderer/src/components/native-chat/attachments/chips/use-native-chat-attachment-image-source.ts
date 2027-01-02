import { useMemo, useState } from 'react'
import { basename, dirname } from '@/lib/path'
import { useLocalImageSrcResult } from '@/components/editor/document-images/useLocalImageSrc'
import { localImagePathToSrc } from '@/components/editor/document-images/local-image-src-path'
import { useIsNativeChatStagedFileInScope } from '../../../../store/native-chat/drafts/native-chat-draft-attachment-staging'
import { isAgentSessionAttachmentStorePath } from '../../../../../../shared/agent-session/agent-session-attachments'
import { isNativeChatPastedImagePath } from '../../../../../../shared/native-chat/attachments/native-chat-image-label'
import { chatImageAccess } from '@/lib/files/access/local-file-access'
import { listedRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { NativeChatImageRuntimeContext } from '../../media/images/native-chat-image-runtime-context'
import { useNativeChatImageOriginal } from '../../media/images/native-chat-image-original'
import {
  useContainCoverImage,
  useNativeChatImageThumbnail
} from '../../media/images/native-chat-image-thumbnail'
import type { NativeChatComposerImageAttachment } from '../../../../store/native-chat/attachments/native-chat-image-attachment'

// Named annotations keep their filename and put the paste ID on the parent folder.
const NAMED_PASTE_FOLDER = /^orca-paste-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function useAttachmentImageSource(
  {
    attachment,
    hostEnvironmentId,
    terminalHost,
    notesScopeKey
  }: {
    attachment: NativeChatComposerImageAttachment
    hostEnvironmentId?: string
    terminalHost?: NativeChatImageRuntimeContext
    notesScopeKey?: string
  },
  active: boolean
) {
  const isPending = attachment.pending === true
  const stagedInScope = useIsNativeChatStagedFileInScope(notesScopeKey, attachment.path)
  const isPairedClientStagedImage = Boolean(hostEnvironmentId && notesScopeKey && stagedInScope)
  // A stored attachment is a path on the paired server, read back through that server.
  const readEnvironmentId =
    hostEnvironmentId &&
    isAgentSessionAttachmentStorePath(attachment.path) &&
    !(notesScopeKey && stagedInScope)
      ? hostEnvironmentId
      : undefined
  const expectedEnvironmentPairingRevision = useAppStoreKey(
    'runtimeEnvironments',
    (runtimeEnvironments) => {
      if (!readEnvironmentId) {
        return undefined
      }
      const environment = runtimeEnvironments.find((entry) => entry.id === readEnvironmentId)
      return listedRuntimeEnvironmentRevision(environment, readEnvironmentId)
    }
  )
  const hostReadContext = useMemo(
    () =>
      readEnvironmentId
        ? {
            target: runtimeTargetForOwnerEnvironment(readEnvironmentId),
            worktreeId: null,
            worktreePath: null,
            expectedEnvironmentPairingRevision
          }
        : undefined,
    [expectedEnvironmentPairingRevision, readEnvironmentId]
  )
  // A terminal paste lives in its host's temp directory, outside the structured chat store.
  const terminalPaste =
    terminalHost !== undefined &&
    !attachment.connectionId &&
    (attachment.previewUrl !== undefined ||
      isNativeChatPastedImagePath(attachment.path) ||
      NAMED_PASTE_FOLDER.test(basename(dirname(attachment.path))))
  const local = useLocalImageSrcResult(
    !isPending && active ? localImagePathToSrc(attachment.path) : undefined,
    attachment.path,
    attachment.connectionId,
    terminalPaste ? terminalHost : hostReadContext,
    // Why chat-image: a draft handed off from the host queue may carry paths a paired client chose.
    chatImageAccess()
  )
  const preview = useNativeChatImageOriginal(attachment.previewUrl)
  const file = useNativeChatImageThumbnail(
    local.src,
    !isPending && local.status !== 'failed',
    { targetWidth: 192, targetHeight: 192, crop: 'cover-center' },
    local.cacheKey
  )
  const [rejectedSrc, setRejectedSrc] = useState<string>()
  const [failedThumbnail, setFailedThumbnail] = useState<string>()
  const decodeFailed = local.src !== undefined && local.src === rejectedSrc
  const availableSrc = file.src && !file.previousSrc && !decodeFailed ? local.src : undefined
  const fileSrc = local.status === 'ready' ? availableSrc : undefined
  const fileThumbnail = file.src === failedThumbnail ? availableSrc : file.src
  const thumbnailSrc = decodeFailed ? preview.src : (fileThumbnail ?? preview.src)
  const coverFit = useContainCoverImage(
    thumbnailSrc,
    thumbnailSrc === fileThumbnail && file.contain
  )
  const fileKey = isPending ? null : (local.cacheKey ?? attachment.path)
  const readFailed = !isPending && (local.status === 'failed' || decodeFailed)
  const imageFailed = isPending ? preview.blocked : file.blocked || readFailed
  const canRetryRead = readFailed && local.cacheKey !== null

  return {
    local,
    preview,
    availableSrc,
    fileSrc,
    thumbnailSrc,
    coverFit,
    fileKey,
    imageFailed,
    canRetryRead,
    isPairedClientStagedImage,
    setRejectedSrc,
    setFailedThumbnail
  }
}
