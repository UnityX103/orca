import { Text, View } from 'react-native'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import type { MobileTerminalArtifactPreviewSource } from '../terminal-artifacts/mobile-terminal-artifact-grant-refresh'
import type { RpcFailure } from '../../transport/rpc/rpc-wire-types'
import {
  isOfficeDocumentMime,
  mobileFileMediaIdentityKey,
  PDF_MIME_TYPE,
  type MobileFileMedia
} from './mobile-file-media'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { MobileMediaPlayback } from './MobileMediaPlayback'
import { fileMediaShareTarget, type RefreshFileSaveTarget } from '../preview/file-save-grant-retry'
import type { MobileVideoAnnotationContext } from './annotations/mobile-video-notes-state'
import { MobileDocumentPreview } from './MobileDocumentPreview'
import { MobilePanZoomImage } from './presentation/MobilePanZoomImage'
import { MobileMediaSwipeStage } from './presentation/MobileMediaSwipeStage'
import type { MobileMediaSwipe } from './presentation/mobile-media-swipe'
import { filePreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { MobileLoadErrorState } from '../../components/feedback/MobileStateView'
import { translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { MobileMediaDownloadProgress } from './MobileMediaDownloadProgress'
import { isSettledMediaState, useMobileFileMediaDownload } from './use-mobile-file-media-download'

type Props = {
  media: MobileFileMedia
  client: MobileFilePreviewRpcSender | null
  connected?: boolean
  title: string
  videoChapters?: string
  swipe?: MobileMediaSwipe | null
  onRefreshShareTarget?: RefreshFileSaveTarget
  refreshTerminalArtifactSource?: (
    source: MobileTerminalArtifactPreviewSource,
    refusal: RpcFailure['error'],
    signal?: AbortSignal
  ) => Promise<MobileTerminalArtifactPreviewSource | null>
}

export function MobileFileMediaPreview(props: Props) {
  const { media } = props
  const key = mobileFileMediaIdentityKey(media)
  if (media.source !== 'terminalArtifact') {
    if (media.mimeType === PDF_MIME_TYPE) {
      return <MobileDocumentPreview key={key} media={media} kind="pdf" />
    }
    if (isOfficeDocumentMime(media.mimeType)) {
      return <MobileDocumentPreview key={key} media={media} kind="office" />
    }
  }
  return <MediaDownload key={key} {...props} />
}

function MediaDownload({
  media,
  client,
  connected = client !== null,
  title,
  videoChapters,
  swipe,
  onRefreshShareTarget,
  refreshTerminalArtifactSource
}: Props) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const t = useMobileTranslation()
  const mimeType = media.mimeType
  const isImage = mimeType.startsWith('image/')
  const download = useMobileFileMediaDownload({
    media,
    client,
    connected,
    refreshTerminalArtifactSource
  })
  const { mediaKey, state, attempt, setAttempt } = download
  if (!isSettledMediaState(state) && (!client || (!connected && !('error' in state)))) {
    return (
      <MobileMediaSwipeStage swipe={swipe}>
        <View style={styles.state}>
          <Text style={styles.stateText}>
            {t('common.waitingForHost', 'Waiting for your computer…')}
          </Text>
        </View>
      </MobileMediaSwipeStage>
    )
  }
  const annotationContext: MobileVideoAnnotationContext | null = mimeType.startsWith('video/')
    ? {
        client,
        worktreeId: media.source === 'terminalArtifact' ? null : media.worktreeId,
        mediaPath: media.source === 'terminalArtifact' ? title : media.relativePath,
        mediaName: title,
        requestFullDownload: download.downloadInFull
      }
    : null
  const playback = {
    mimeType,
    title,
    swipe,
    annotationContext,
    videoChapters,
    shareTarget: fileMediaShareTarget(media),
    onRefreshShareTarget
  }
  if ('stream' in state) {
    return (
      <MobileMediaPlayback
        key={`stream-${mediaKey}-${attempt}`}
        stream={state.stream}
        {...playback}
        onStreamFallback={download.downloadInFull}
        onStreamError={download.fail}
        onRetry={() => setAttempt((n) => n + 1)}
      />
    )
  }
  if ('uri' in state) {
    if (isImage) {
      return (
        <View style={styles.imageContainer}>
          <MobilePanZoomImage
            uri={state.uri}
            swipe={swipe}
            onError={() =>
              download.fail(
                translate('files.filePreviewScreen.loadFailed', 'Unable to load preview')
              )
            }
            label={t('files.filePreviewBody.imageLabel', '{{title}} image', { title })}
          />
        </View>
      )
    }
    return <MobileMediaPlayback key={state.uri} uri={state.uri} {...playback} />
  }
  if ('hostOutdated' in state || 'error' in state) {
    const error =
      'error' in state && state.error === 'File changed during download. Retry the preview'
        ? t('files.fileMediaPreview.changed', 'File changed during download. Retry the preview')
        : 'error' in state
          ? state.error
          : ''
    return (
      <MobileMediaSwipeStage swipe={swipe}>
        {'hostOutdated' in state ? (
          <HostUpdateNotice
            variant="screen"
            feature={t(
              'files.fileMediaPreview.needsNewerOrca',
              'Previewing media needs a newer version.'
            )}
          />
        ) : (
          <MobileLoadErrorState error={error} onRetry={() => setAttempt(attempt + 1)} />
        )}
      </MobileMediaSwipeStage>
    )
  }
  return (
    <MobileMediaDownloadProgress
      bytes={state.bytes}
      total={state.total}
      loadingLabel={t('files.fileMediaPreview.loading', 'Loading media...')}
    />
  )
}
