import { useMemo } from 'react'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import {
  encodeChatAttachmentShareRelativePath,
  encodeTerminalArtifactShareRelativePath
} from '#shared/native-chat/attachments/chat-attachment-file-share-ref'
import { translate } from '../../i18n/mobile-i18n'
import type { BridgeFileShareParams } from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import {
  NativeVerbError,
  useNativeVerbs
} from '../../mobile-web-shell/bridge/native-capabilities/use-native-verbs'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import {
  FileShareRefusedError,
  type FileSaveDestination,
  type FileSharer,
  type FileShareTarget
} from './file-sharer-contract'

// Names the refusals retrying cannot fix; anything else stays as it came.
function withRefusalCopy(error: unknown, tooLarge: string, hostOutdated: string): unknown {
  const reason = error instanceof NativeVerbError ? error.reason : null
  return reason === 'native_media_too_large'
    ? new FileShareRefusedError(tooLarge)
    : reason === 'native_file_host_outdated'
      ? new FileShareRefusedError(hostOutdated)
      : error
}

function toBridgeParams(
  file: FileShareTarget,
  executionHost: `runtime:${string}` | undefined
): BridgeFileShareParams {
  const host = executionHost ? { executionHost } : {}
  if ('attachmentPath' in file) {
    return { attachmentPath: file.attachmentPath, ...host }
  }
  if ('absolutePath' in file) {
    return {
      worktreeId: file.worktreeId,
      absolutePath: file.absolutePath,
      grantId: file.grantId,
      ...host
    }
  }
  return { worktreeId: file.worktreeId, relativePath: file.relativePath, ...host }
}

function toLegacyShareParams(
  file: FileShareTarget,
  executionHost: `runtime:${string}` | undefined
): BridgeFileShareParams | null {
  const host = executionHost ? { executionHost } : {}
  if ('attachmentPath' in file) {
    const relativePath = encodeChatAttachmentShareRelativePath(file.attachmentPath)
    return file.worktreeId && relativePath
      ? { worktreeId: file.worktreeId, relativePath, ...host }
      : null
  }
  if ('absolutePath' in file) {
    const relativePath = encodeTerminalArtifactShareRelativePath(file.grantId, file.absolutePath)
    return file.worktreeId && relativePath
      ? { worktreeId: file.worktreeId, relativePath, ...host }
      : null
  }
  return null
}

function mapNativeFileError(error: unknown, forSave: boolean): unknown {
  if (!(error instanceof NativeVerbError)) {
    return error
  }
  if (error.reason === 'native_media_too_large') {
    return new FileShareRefusedError(
      forSave
        ? translate(
            'files.fileExplorerRowActions.saveTooLarge',
            'Files larger than 256 MB can’t be saved from the phone'
          )
        : translate(
            'files.fileExplorerRowActions.shareTooLarge',
            'Files larger than 256 MB can’t be shared from the phone'
          )
    )
  }
  if (error.reason === 'native_file_host_outdated') {
    return new FileShareRefusedError(
      forSave
        ? translate(
            'files.fileExplorerRowActions.saveHostOutdated',
            'Update Orca where this workspace runs to save files'
          )
        : translate(
            'files.fileExplorerRowActions.shareHostOutdated',
            'Update Orca where this workspace runs to share files'
          )
    )
  }
  if (error.reason === 'native_image_permission_denied') {
    return new FileShareRefusedError(
      translate(
        'chat.nativeChatImageViewer.photosAccessDenied',
        'Allow Orca to add photos in Settings'
      )
    )
  }
  return error
}

// Older shells lack the verb, so callers get null and offer no Share/Save.
export function useFileSharer(): FileSharer | null {
  const verbs = useNativeVerbs()
  const server = parseExecutionHostId(useWorkspaceExecutionHost())
  const executionHost = server?.kind === 'runtime' ? server.id : undefined
  return useMemo(() => {
    if (!verbs.canShareFiles && !verbs.canSaveFiles) {
      return null
    }
    const host = executionHost ? { executionHost } : {}
    const shareWithCompat = async (file: FileShareTarget): Promise<void> => {
      try {
        await verbs.shareFile(toBridgeParams(file, executionHost))
      } catch (error) {
        // Older installed shells only accept worktreeId + relativePath on native.file.share; fall
        // back to the desktop's virtual attachment/artifact share path when rejected by schema.
        const legacy =
          error instanceof NativeVerbError && error.reason === 'native_verb_params'
            ? toLegacyShareParams(file, executionHost)
            : null
        if (legacy) {
          await verbs.shareFile(legacy)
          return
        }
        throw error
      }
    }
    const share = async (file: FileShareTarget): Promise<void> => {
      try {
        await shareWithCompat(file)
      } catch (error) {
        throw mapNativeFileError(error, false)
      }
    }
    const save = async (file: FileShareTarget): Promise<FileSaveDestination> => {
      try {
        if (verbs.canSaveFiles) {
          return await verbs.saveFile(toBridgeParams(file, executionHost))
        }
        await shareWithCompat(file)
        return 'sheet'
      } catch (error) {
        throw mapNativeFileError(error, true)
      }
    }
    return {
      share,
      save,
      cancel: () => {
        if (verbs.canShareFiles) {
          void verbs.cancelFileShare().catch(() => {})
        }
      },
      cancelSave: () => {
        if (verbs.canSaveFiles) {
          void verbs.cancelFileSave().catch(() => {})
        }
        if (verbs.canShareFiles) {
          void verbs.cancelFileShare().catch(() => {})
        }
      },
      saveVideo: verbs.canSaveVideos
        ? async (file) => {
            try {
              await verbs.saveVideo({ ...file, ...host })
            } catch (error) {
              // The copy may still reach the gallery, so an offered Retry could add a duplicate.
              if (isRpcDeliveryUnknown(error)) {
                throw new FileShareRefusedError(
                  translate(
                    'files.filePreviewShare.videoSaveUnconfirmed',
                    'Couldn’t confirm the save. Check your gallery before saving again.'
                  )
                )
              }
              if (
                error instanceof NativeVerbError &&
                error.reason === 'native_image_permission_denied'
              ) {
                throw new FileShareRefusedError(
                  translate(
                    'chat.nativeChatImageViewer.photosAccessDenied',
                    'Allow Orca to add photos in Settings'
                  )
                )
              }
              throw withRefusalCopy(
                error,
                translate(
                  'files.filePreviewShare.videoTooLarge',
                  'Videos over 256 MB can’t be saved to the phone'
                ),
                translate(
                  'files.filePreviewShare.videoHostOutdated',
                  'Update Orca where this workspace runs to save videos'
                )
              )
            }
          }
        : null,
      cancelVideoSave: () => {
        if (verbs.canSaveVideos) {
          void verbs.cancelVideoSave().catch(() => {})
        }
      }
    }
  }, [verbs, executionHost])
}
