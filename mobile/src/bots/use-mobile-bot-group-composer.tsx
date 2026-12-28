import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { isChatAttachmentStorePath } from '../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { folderWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import {
  createMobileFilePreviewHref,
  encodeMobileMediaSiblingsParam
} from '../files/preview/mobile-file-preview-route'
import { useRouteHandoff } from '../navigation/route-handoff'
import { workspaceRouteParams } from '../navigation/workspace-execution-host'
import type { MobileNativeChatOpenFileOptions } from '../session/native-chat/links/mobile-native-chat-open-file-context'
import { useMobileNativeChatFileAttachments } from '../session/native-chat/composer/attachments/use-mobile-native-chat-file-attachments'
import type { BotGroupRoomPlace } from './bot-group-room-host'
import { useMemo, useCallback } from 'react'
import { Users } from 'lucide-react-native'
import { BOTS_GROUP_COMPACT_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'
import type { Bot } from '../../../src/shared/bot-types'
import type { BotGroup } from '../../../src/shared/bots/groups/bot-group'
import {
  botGroupDraftAudience,
  formatBotGroupAudience
} from '../../../src/shared/bots/groups/bot-group-mentions'
import { useHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MobileBotAvatar } from './avatars/MobileBotAvatar'
import { mobileBotAvatarSource, mobileBotGroupFaces } from './host-bot-row-facts'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useBotDraftImages } from './core/use-bot-draft-images'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

/** The group composer's `@` members, the room's faces, who the draft reaches, the one bot that would answer, and its photos. */
export function useMobileBotGroupComposer(
  group: BotGroup | undefined,
  bots: readonly Pick<Bot, 'id' | 'name' | 'avatar'>[],
  composerDraft: { key: string; text: string; edit: (change: (text: string) => string) => void },
  client: RpcClient,
  /** The host takes a post's photos; an older one takes text only. */
  takesPhotos: boolean,
  connected: boolean,
  place: BotGroupRoomPlace,
  onError: (message: string) => void
) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const draft = composerDraft.text
  const { hostCapabilities } = useHostProtocolGates()
  // An older host reads a `/compact` post as words.
  const runsCompact = hostCapabilities?.includes(BOTS_GROUP_COMPACT_RUNTIME_CAPABILITY) ?? false
  // Photos upload to a member's session, as the desktop's do.
  const uploadTo = takesPhotos ? (group?.members[0]?.sessionId ?? null) : null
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
  const draftAudience = group
    ? botGroupDraftAudience(
        draft,
        group,
        bots,
        photos.images.length > 0 || files.files.length > 0 || !runsCompact
      )
    : 'invalid'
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
  /** Opens the photo library; undefined hides the composer's +. */
  const attachPhotos = uploadTo ? () => void photos.attach() : undefined
  const router = useRouteHandoff()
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
    imageSource
  }
}
