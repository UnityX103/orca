import { ActivityIndicator, Text, View } from 'react-native'
import { MobileLoadErrorState } from '../../components/feedback/MobileStateView'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useThemedStyles } from '../../theme/themed-styles'
import { AttachmentOverSizeLimitError } from '../../../../src/shared/agent-session/agent-session-attachment-paged-read'
import { MobileMediaSwipeStage } from '../media/presentation/MobileMediaSwipeStage'
import type { MobileMediaSwipe } from '../media/presentation/mobile-media-swipe'
import { formatPreviewByteLength } from '../preview/mobile-file-preview-response'
import { chatAttachmentPreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { TEXT_ATTACHMENT_HOST_UPDATE_ERROR } from './mobile-chat-attachment-read'

export function MobileChatAttachmentErrorBody({
  hostId,
  error,
  swipe,
  onRetry
}: {
  hostId: string
  error: unknown
  swipe: MobileMediaSwipe | null
  onRetry: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  return (
    <MobileMediaSwipeStage swipe={swipe}>
      {error instanceof Error && error.message === TEXT_ATTACHMENT_HOST_UPDATE_ERROR ? (
        <HostUpdateNotice
          variant="screen"
          hostId={hostId}
          feature={t(
            'chat.attachmentPreview.hostUpdateFeature',
            'Attachment previews need a newer version.'
          )}
        />
      ) : (
        <MobileLoadErrorState
          error={
            error instanceof AttachmentOverSizeLimitError
              ? new Error(
                  t('chat.attachmentPreview.tooLarge', 'This file is too large to preview.')
                )
              : error
          }
          onRetry={onRetry}
        />
      )}
    </MobileMediaSwipeStage>
  )
}

export function MobileChatAttachmentLoadingBody({
  bytes,
  total,
  swipe
}: {
  bytes: number
  total: number
  swipe: MobileMediaSwipe | null
}): React.JSX.Element {
  const styles = useThemedStyles(chatAttachmentPreviewStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const progressPercent = total > 0 ? Math.min(100, Math.round((bytes / total) * 100)) : 0
  return (
    <MobileMediaSwipeStage swipe={swipe}>
      <View style={styles.state}>
        <ActivityIndicator color={colors.textSecondary} />
        <Text style={styles.stateText}>
          {total
            ? t('files.fileMediaPreview.downloading', 'Downloading {{bytes}} of {{total}}', {
                bytes: formatPreviewByteLength(bytes, t, locale),
                total: formatPreviewByteLength(total, t, locale)
              })
            : t('chat.attachmentPreview.loading', 'Loading attachment…')}
        </Text>
        {total > 0 ? (
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${progressPercent}%` }]} />
          </View>
        ) : null}
      </View>
    </MobileMediaSwipeStage>
  )
}
