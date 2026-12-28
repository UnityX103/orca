import { useCallback, useMemo } from 'react'
import { Users } from 'lucide-react-native'
import type { Bot } from '../../../src/shared/bot-types'
import type { BotGroup, BotGroupMessage } from '../../../src/shared/bots/bot-group'
import {
  botGroupDraftAudience,
  formatBotGroupAudience
} from '../../../src/shared/bots/bot-group-mentions'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { isChatAttachmentStorePath } from '../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { folderWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import {
  createMobileFilePreviewHref,
  encodeMobileMediaSiblingsParam
} from '../files/preview/mobile-file-preview-route'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useRouteHandoff } from '../navigation/route-handoff'
import { workspaceRouteParams } from '../navigation/workspace-execution-host'
import type { MobileNativeChatOpenFileOptions } from '../session/native-chat/links/mobile-native-chat-open-file-context'
import {
  nativeChatTextWithFileReferences,
  type PendingNativeChatFile
} from '../session/native-chat/composer/attachments/mobile-native-chat-file-attachment'
import { useMobileNativeChatFileAttachments } from '../session/native-chat/composer/attachments/use-mobile-native-chat-file-attachments'
import { MobileBotAvatar } from './MobileBotAvatar'
import { botFailureMessage } from './bot-failure-message'
import { sendGroupPost } from './bot-group-operations'
import type { BotGroupRoomPlace } from './bot-group-room-host'
import { mobileBotAvatarSource, mobileBotGroupFaces } from './host-bot-row-facts'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useBotDraftImages } from './use-bot-draft-images'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

type GroupComposerDraft = {
  key: string
  text: string
  edit: (change: (text: string) => string) => void
  clearForSend: (text: string) => void
  restoreRefused: (text: string) => void
}

/** The group composer's `@` members, the room's faces, who the draft reaches, the one bot that would answer, and its media attachments. */
export function useMobileBotGroupComposer(
  group: BotGroup | undefined,
  bots: readonly Pick<Bot, 'id' | 'name' | 'avatar'>[],
  composerDraft: GroupComposerDraft,
  client: RpcClient,
  /** The host takes a post's attachments; an older one takes text only. */
  takesAttachments: boolean,
  connected: boolean,
  place: Pick<BotGroupRoomPlace, 'groupId' | 'pairedHostId' | 'executionHost'>,
  threadId: string | undefined,
  followUps: boolean | null,
  onSent: (message: BotGroupMessage) => void,
  onError: (message: string | null) => void
) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const draft = composerDraft.text
  // Attachments upload to a member's session, as the desktop's do.
  const uploadTo = takesAttachments ? (group?.members[0]?.sessionId ?? null) : null
  const photos = useBotDraftImages({
    client,
    draftKey: composerDraft.key,
    sessionId: uploadTo,
    editText: composerDraft.edit,
    showToast: onError,
    markersInText: false
  })
  const files = useMobileNativeChatFileAttachments({
    client,
    sessionId: uploadTo,
    scopeKey: composerDraft.key,
    enabled: Boolean(uploadTo) && connected,
    showToast: onError
  })
  const draftAudience = group ? botGroupDraftAudience(draft, group, bots) : 'invalid'
  // The one bot that would answer, whose agent the composer's commands follow.
  const recipientId =
    draftAudience !== 'invalid' && draftAudience.ids.length === 1 ? draftAudience.ids[0] : null
  const memberBots = useMemo(
    () => bots.filter((bot) => group?.members.some((member) => member.botId === bot.id)),
    [bots, group?.members]
  )
  // This computer's members, then bots on paired computers as the room saved them, as the desktop lists them.
  const roomMentions = useMemo(
    () => [
      ...[...memberBots, ...(group?.remoteMembers ?? [])].map((bot) => ({
        name: bot.name,
        icon: <MobileBotAvatar avatar={mobileBotAvatarSource(bot)} size={20} />
      })),
      { name: 'everyone', icon: <Users size={20} color={colors.textSecondary} strokeWidth={2} /> }
    ],
    [memberBots, group?.remoteMembers, colors]
  )
  // Who is in the room, for its picture.
  const faces = useMemo(() => (group ? mobileBotGroupFaces(group, bots) : []), [group, bots])
  const audience = group ? formatBotGroupAudience(draftAudience, group, bots, t) : ''
  const attachPhotos = uploadTo ? () => void photos.attach() : undefined
  const attachVideos = uploadTo ? () => void files.attachVideos() : undefined
  const attachFiles = uploadTo ? () => void files.attachFiles() : undefined
  const openAttachmentFile = useCallback(
    (pathText: string, openOptions?: MobileNativeChatOpenFileOptions) => {
      if (!isChatAttachmentStorePath(pathText)) {
        return
      }
      const relayed =
        place.executionHost && place.executionHost !== LOCAL_EXECUTION_HOST_ID
          ? place.executionHost
          : undefined
      const mediaSiblings = openOptions?.mediaSiblings
        ? encodeMobileMediaSiblingsParam(openOptions.mediaSiblings)
        : undefined
      router.push(
        createMobileFilePreviewHref({
          hostId: place.pairedHostId,
          ...workspaceRouteParams(relayed),
          worktreeId: group ? folderWorkspaceKey(group.folderWorkspaceId) : '',
          source: 'chatAttachment',
          absolutePath: pathText,
          videoChapters: openOptions?.videoChapters,
          ...(mediaSiblings ? { mediaSiblings } : {})
        })
      )
    },
    [group, place.executionHost, place.pairedHostId, router]
  )
  const send = async (text: string): Promise<boolean> => {
    if (!group) {
      return false
    }
    const sentFiles = files.files.filter(
      (file): file is PendingNativeChatFile & { path: string } => file.path !== null
    )
    const wireText = nativeChatTextWithFileReferences(text, sentFiles)
    composerDraft.clearForSend(text)
    const sent = photos.images
    photos.clearSent(sent.map((image) => image.id))
    files.removeFiles(sentFiles.map((file) => file.id))
    try {
      const result = await sendGroupPost(client, {
        groupId: place.groupId,
        revision: group.revision,
        threadId,
        text: wireText,
        queueFollowUps: followUps,
        images: sent.map((image) => image.path)
      })
      onSent(result.message)
      onError(null)
      return true
    } catch (error) {
      composerDraft.restoreRefused(text)
      photos.returnRefused(sent)
      files.restoreFiles(sentFiles)
      onError(botFailureMessage(error) ?? String(error))
      return false
    }
  }
  const imageSource = useMemo(() => ({ client, worktreeId: '' }), [client])
  return {
    recipientId,
    roomMentions,
    faces,
    audience,
    photos,
    files,
    attachPhotos,
    attachVideos,
    attachFiles,
    openAttachmentFile,
    send,
    imageSource
  }
}
