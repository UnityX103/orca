import {
  nativeChatTextWithFileReferences,
  type PendingNativeChatFile
} from '../session/native-chat/composer/attachments/mobile-native-chat-file-attachment'
import type { useMobileNativeChatFileAttachments } from '../session/native-chat/composer/attachments/use-mobile-native-chat-file-attachments'
import { useEffect, useEffectEvent } from 'react'
import type { BotGroup, BotGroupMessage } from '../../../src/shared/bots/groups/bot-group'
import type { BotGroupTranscriptAction } from '../../../src/shared/bots/groups/bot-group-transcript'
import { randomV4Uuid } from '../platform/random-v4-uuid'
import { unconfirmedSendRestoredMessage } from '../session/native-chat/composer/delivery/use-mobile-native-chat-unconfirmed-sends'
import {
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs,
  useMobileNativeChatDraftInputs
} from '../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import type { MobileNativeChatUnconfirmedPost } from '../session/native-chat/composer/drafts/mobile-native-chat-saved-drafts'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { isRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import { botFailureMessage } from './core/bot-failure-message'
import { sendGroupPost } from './bot-group-operations'
import type { useBotDraftImages } from './core/use-bot-draft-images'
import type { useMobileBotGroupDraft } from './use-mobile-bot-group-draft'

// The host trims a post's words, so a space typed after it came back leaves it the same post.
const postKey = ({ text, images }: Omit<MobileNativeChatUnconfirmedPost, 'id'>): string =>
  JSON.stringify([text.trim(), images])

/** The room composer's send; a post whose reply was lost stays one post when it is sent again. */
export function useMobileBotGroupSend({
  client,
  group,
  threadId,
  followUps,
  draft,
  photos,
  files,
  messages,
  apply,
  setError
}: {
  client: RpcClient
  group: BotGroup | undefined
  threadId: string | undefined
  /** Null until the paired desktop reports it. */
  followUps: boolean | null
  draft: ReturnType<typeof useMobileBotGroupDraft>
  files: Pick<
    ReturnType<typeof useMobileNativeChatFileAttachments>,
    'files' | 'removeFiles' | 'restoreFiles'
  >
  photos: Pick<ReturnType<typeof useBotDraftImages>, 'images' | 'clearSent' | 'returnRefused'>
  /** The room's loaded posts. */
  messages: readonly BotGroupMessage[] | undefined
  apply: (action: BotGroupTranscriptAction) => void
  setError: (message: string | null) => void
}): (text: string) => Promise<boolean> {
  const remember = (unconfirmedPost: MobileNativeChatUnconfirmedPost | undefined): void =>
    updateMobileNativeChatDraftInputs(draft.key, (held) => ({ ...held, unconfirmedPost }))
  const returned = useMobileNativeChatDraftInputs(draft.key, 'unconfirmedPost')
  const landed = messages?.some((message) => message.id === returned?.id) ?? false
  // It arrived; only the reply to its send was lost.
  const settleLanded = useEffectEvent(() => {
    if (!returned) {
      return
    }
    // A draft with other words or photos is a message of its own, so it stays whole.
    const attached = photos.images.map(({ path }) => ({ path }))
    const uploaded = files.files.filter(
      (file): file is PendingNativeChatFile & { path: string } => file.path !== null
    )
    const matchingFiles =
      uploaded.length > 0 &&
      uploaded.length === files.files.length &&
      nativeChatTextWithFileReferences(draft.text, uploaded) === returned.text
    const samePhotos = postKey({ text: returned.text, images: attached }) === postKey(returned)
    if (
      samePhotos &&
      (matchingFiles || files.files.length === 0) &&
      draft.clearReturned(matchingFiles ? draft.text : returned.text)
    ) {
      photos.clearSent(photos.images.map(({ id }) => id))
      if (matchingFiles) {
        files.removeFiles(uploaded.map(({ id }) => id))
      }
    }
    remember(undefined)
    setError(null)
  })
  useEffect(() => {
    if (landed) {
      settleLanded()
    }
  }, [landed])

  return async (text) => {
    if (!group) {
      return false
    }
    const sent = photos.images
    const sentFiles = files.files.filter(
      (file): file is PendingNativeChatFile & { path: string } => file.path !== null
    )
    const wireText = nativeChatTextWithFileReferences(text, sentFiles)
    const post = { text: wireText, images: sent.map(({ path }) => ({ path })) }
    const last = readMobileNativeChatDraftInputs(draft.key).unconfirmedPost
    const messageId = last && postKey(last) === postKey(post) ? last.id : randomV4Uuid()
    draft.clearForSend(text)
    photos.clearSent(sent.map((image) => image.id))
    files.removeFiles(sentFiles.map((file) => file.id))
    try {
      const result = await sendGroupPost(client, {
        groupId: group.id,
        revision: group.revision,
        threadId,
        messageId,
        text: wireText,
        queueFollowUps: followUps,
        images: post.images.map(({ path }) => path)
      })
      apply({ kind: 'sent', message: result.message })
      if (last) {
        remember(undefined)
      }
      setError(null)
      return true
    } catch (error) {
      draft.restoreRefused(text)
      photos.returnRefused(sent)
      files.restoreFiles(sentFiles)
      remember({ id: messageId, ...post })
      setError(
        isRpcDeliveryUnknown(error)
          ? unconfirmedSendRestoredMessage()
          : (botFailureMessage(error) ?? String(error))
      )
      return false
    }
  }
}
