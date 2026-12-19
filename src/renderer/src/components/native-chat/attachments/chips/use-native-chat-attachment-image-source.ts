import { useMemo } from 'react'
import { useLocalImageSrc } from '@/components/editor/document-images/useLocalImageSrc'
import { localImagePathToSrc } from '@/components/editor/document-images/local-image-src-path'
import { useIsNativeChatStagedFileInScope } from '../../drafts/native-chat-draft-attachment-staging'
import { isAgentSessionAttachmentStorePath } from '../../../../../../shared/agent-session/agent-session-attachments'
import { chatImageAccess } from '@/lib/files/access/local-file-access'
import { listedRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { NativeChatComposerImageAttachment } from './native-chat-image-attachment'

export function useAttachmentImageSource(
  {
    attachment,
    hostEnvironmentId,
    notesScopeKey
  }: {
    attachment: NativeChatComposerImageAttachment
    hostEnvironmentId?: string
    notesScopeKey?: string
  },
  active: boolean
) {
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
  const localSrc = useLocalImageSrc(
    !attachment.pending && active ? localImagePathToSrc(attachment.path) : undefined,
    attachment.path,
    attachment.connectionId,
    hostReadContext,
    // Why chat-image: a draft handed off from the host queue may carry paths a paired client chose.
    chatImageAccess()
  )
  return { localSrc, isPairedClientStagedImage }
}
