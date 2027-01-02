import { useEffect, useRef, useState, type SyntheticEvent } from 'react'
import { Text, View } from 'react-native'
import { CircleAlert } from 'lucide-react-native'
import { MobileStateButton, MobileStateView } from '../../components/feedback/MobileStateView'
import { TransientToast } from '../../components/feedback/TransientToast'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { FileShareTarget } from '../../platform/file-sharing/file-sharer-contract'
import { filePreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { useThemedStyles } from '../../theme/themed-styles'
import { spacing } from '../../theme/mobile-theme'
import { MobileMediaSwipeStage } from './presentation/MobileMediaSwipeStage'
import type { MobileMediaSwipe } from './presentation/mobile-media-swipe'
import type { MobileProgressiveMediaStream } from './mobile-progressive-media-source'
import type { MobileVideoAnnotationContext } from './annotations/mobile-video-notes-state'
import { useMobileVideoAnnotator } from './annotations/use-mobile-video-annotator'
import { MobileVideoChapters } from './annotations/MobileVideoChapters'
import { MobileVideoMarkOverlay } from './annotations/MobileVideoMarkOverlay'
import { MobileVideoAnnotatorPanel } from './annotations/MobileVideoAnnotatorPanel'
import { MobileVideoOverlayActions } from './MobileVideoOverlayActions'
import { useMobileMediaSaveShare } from './use-mobile-media-save-share'
import type { RefreshFileSaveTarget } from '../preview/file-save-grant-retry'

export type MobileMediaPlaybackShareTarget = FileShareTarget

export type MobileMediaPlaybackProps = {
  uri?: string
  stream?: MobileProgressiveMediaStream
  mimeType: string
  title: string
  shareTarget?: MobileMediaPlaybackShareTarget | null
  onRefreshShareTarget?: RefreshFileSaveTarget
  swipe?: MobileMediaSwipe | null
  videoChapters?: string
  annotationContext?: MobileVideoAnnotationContext | null
  onStreamFallback?: () => void
  onStreamError?: (message: string) => void
  onRetry?: () => void
}

type PlaybackFailure = {
  kind: 'csp' | 'playback'
  message?: string
  details: string | null
}

const MEDIA_ERROR_NAMES: Readonly<Record<number, string>> = {
  1: 'MEDIA_ERR_ABORTED',
  2: 'MEDIA_ERR_NETWORK',
  3: 'MEDIA_ERR_DECODE',
  4: 'MEDIA_ERR_SRC_NOT_SUPPORTED'
}

export function describeMobileMediaError(
  code: number | undefined,
  mimeType: string
): string | null {
  if (typeof code !== 'number' || !Number.isFinite(code)) {
    return mimeType || null
  }
  const label = MEDIA_ERROR_NAMES[code]
  const codeText = label ? `MediaError ${code} (${label})` : `MediaError ${code}`
  return mimeType ? `${codeText} · ${mimeType}` : codeText
}

export function MobileMediaPlayback({
  uri,
  stream,
  mimeType,
  title,
  shareTarget = null,
  onRefreshShareTarget,
  swipe = null,
  videoChapters,
  annotationContext = null,
  onStreamFallback,
  onStreamError,
  onRetry
}: MobileMediaPlaybackProps) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const t = useMobileTranslation()
  const mediaRef = useRef<HTMLMediaElement>(null)
  const detachRef = useRef<(() => void) | null>(null)
  const fallbackRef = useRef(onStreamFallback)
  const streamErrorRef = useRef(onStreamError)
  const [failure, setFailure] = useState<PlaybackFailure | null>(null)
  const {
    available: canSaveOrShare,
    sharing,
    saving,
    shareError,
    toast,
    saveMedia,
    shareMedia
  } = useMobileMediaSaveShare(shareTarget, title, onRefreshShareTarget)
  const isAudio = mimeType.startsWith('audio/')
  const canAnnotateVideo = !isAudio && annotationContext !== null
  const annotator = useMobileVideoAnnotator({
    enabled: canAnnotateVideo && failure === null,
    videoRef: mediaRef,
    context: annotationContext
  })
  // Keep blob: URIs free of media fragments (#t=...): iOS WKWebView fails to resolve blob URLs with fragments.
  const playbackSrc = !stream && uri ? uri : ''

  useEffect(() => {
    fallbackRef.current = onStreamFallback
    streamErrorRef.current = onStreamError
  })

  useEffect(() => {
    const failWith = (next: PlaybackFailure): void => {
      detachRef.current?.()
      detachRef.current = null
      setFailure((current) => current ?? next)
    }
    const blockedMedia = (event: SecurityPolicyViolationEvent): void => {
      if (event.effectiveDirective === 'media-src') {
        failWith({ kind: 'csp', details: 'CSP blocked media-src' })
      }
    }
    document.addEventListener('securitypolicyviolation', blockedMedia)
    const media = mediaRef.current
    if (stream && media) {
      const detach = stream.attach(media, {
        onFallback: () => {
          detachRef.current = null
          fallbackRef.current?.()
        },
        onError: (error) => {
          const message =
            error instanceof Error && error.message
              ? error.message
              : t(
                  'files.fileMediaPreview.unsupportedCodec',
                  'Unable to play this media file. Its codec may not be supported on this device.'
                )
          failWith({
            kind: 'playback',
            message: error instanceof Error && error.message ? error.message : undefined,
            details: describeMobileMediaError(undefined, mimeType)
          })
          streamErrorRef.current?.(message)
        }
      })
      detachRef.current = detach
      return () => {
        document.removeEventListener('securitypolicyviolation', blockedMedia)
        detachRef.current = null
        detach()
      }
    }
    if (media && playbackSrc && media.getAttribute('src') !== playbackSrc) {
      media.src = playbackSrc
    }
    return () => {
      document.removeEventListener('securitypolicyviolation', blockedMedia)
      if (media) {
        media.pause()
        media.removeAttribute('src')
        media.load()
      }
    }
  }, [mimeType, playbackSrc, stream])

  if (failure) {
    const message =
      shareError ||
      failure.message ||
      (failure.kind === 'csp'
        ? t(
            'files.fileMediaPreview.updateRequired',
            'Update Orca Mobile to play media in this workspace'
          )
        : t(
            'files.fileMediaPreview.unsupportedCodec',
            'Unable to play this media file. Its codec may not be supported on this device.'
          ))
    const action = canSaveOrShare
      ? {
          label: sharing
            ? t('files.fileMediaPreview.preparingShare', 'Preparing to share…')
            : t('files.fileExplorerRowActions.share', 'Share'),
          onPress: shareMedia
        }
      : onRetry
        ? {
            label: t('common.retry', 'Retry'),
            onPress: onRetry
          }
        : null
    return (
      <MobileMediaSwipeStage swipe={swipe}>
        <MobileStateView
          icon={CircleAlert}
          title={t('common.loadError.title', 'Unable to Load')}
          message={message}
          details={failure.details}
          action={action}
        />
      </MobileMediaSwipeStage>
    )
  }

  const handleError = (event: SyntheticEvent<HTMLMediaElement>): void => {
    const shouldFallback =
      stream !== undefined && mediaRef.current !== null && mediaRef.current.readyState < 2
    detachRef.current?.()
    detachRef.current = null
    if (shouldFallback && fallbackRef.current) {
      fallbackRef.current()
      return
    }
    const details = describeMobileMediaError(event.currentTarget?.error?.code, mimeType)
    setFailure((current) => current ?? { kind: 'playback', details })
    if (stream !== undefined) {
      streamErrorRef.current?.(
        t(
          'files.fileMediaPreview.unsupportedCodec',
          'Unable to play this media file. Its codec may not be supported on this device.'
        )
      )
    }
  }

  const props = {
    ...(playbackSrc ? { src: playbackSrc } : {}),
    controls: true,
    // The shell drops WebView downloads, so Chromium's Download menu item would do nothing.
    controlsList: 'nodownload',
    preload: 'metadata',
    'aria-label': title,
    ref: (element: HTMLMediaElement | null): void => {
      mediaRef.current = element
    },
    onError: handleError
  }
  if (isAudio) {
    return (
      <MobileMediaSwipeStage swipe={swipe} guardVideoControls>
        <View style={styles.audioStage}>
          {title ? (
            <Text style={styles.audioTitle} numberOfLines={2}>
              {title}
            </Text>
          ) : null}
          <audio {...props} style={{ width: '100%' }} />
          {canSaveOrShare ? (
            <MobileStateButton
              label={
                saving
                  ? t('files.filePreviewSave.preparing', 'Saving to device…')
                  : t('files.filePreviewSave.saveToDevice', 'Save to device')
              }
              onPress={saveMedia}
            />
          ) : null}
          <TransientToast message={toast} bottomInset={spacing.lg} />
        </View>
      </MobileMediaSwipeStage>
    )
  }
  return (
    <View style={{ flex: 1 }}>
      {/* Disable horizontal sibling swipe while annotating so touch drags draw boxes cleanly. */}
      <MobileMediaSwipeStage swipe={annotator.annotating ? null : swipe} guardVideoControls>
        <View
          style={[styles.videoStage, { position: 'relative' }]}
          onLayout={(event) => {
            const { width, height } = event.nativeEvent.layout
            annotator.setStageSize({ width, height })
          }}
        >
          <video
            {...props}
            controls={!annotator.annotating}
            playsInline
            style={{ width: '100%', maxHeight: '100%', objectFit: 'contain' }}
          />
          {!annotator.annotating ? (
            <MobileVideoOverlayActions
              showSave={canSaveOrShare}
              saving={saving}
              onSave={saveMedia}
              showAnnotate={canAnnotateVideo}
              noteCount={annotator.notes.length}
              onAnnotate={annotator.enterAnnotating}
            />
          ) : null}
          {canAnnotateVideo && annotator.annotating && annotator.overlayRect ? (
            <MobileVideoMarkOverlay
              rect={annotator.overlayRect}
              notes={annotator.visibleNotes}
              pending={annotator.visiblePending}
              selectedId={annotator.editingId ?? annotator.pending?.id ?? null}
              disabled={annotator.busy}
              onPlace={(mark) => void annotator.placeMark(mark)}
              onSelect={annotator.selectNoteById}
              onMove={annotator.moveMark}
            />
          ) : null}
        </View>
      </MobileMediaSwipeStage>
      {videoChapters && !annotator.annotating ? (
        <MobileVideoChapters
          title={videoChapters}
          time={annotator.currentTime}
          duration={annotator.duration}
          onSeek={(time) => {
            const video = mediaRef.current
            if (video) {
              video.currentTime = time
            }
          }}
        />
      ) : null}
      {canAnnotateVideo && annotator.annotating ? (
        <MobileVideoAnnotatorPanel
          playing={annotator.playing}
          currentTime={annotator.currentTime}
          duration={annotator.duration}
          notes={annotator.notes}
          noteTimes={annotator.noteTimes}
          timeDigits={annotator.timeDigits}
          pending={annotator.pending}
          editingId={annotator.editingId}
          draftText={annotator.draftText}
          busy={annotator.busy}
          savingStash={annotator.savingStash}
          canStash={annotator.canStash}
          statusMessage={annotator.statusMessage}
          onTogglePlay={annotator.togglePlay}
          onSeek={annotator.seekTo}
          onStep={annotator.stepBy}
          onDraftTextChange={annotator.setDraftText}
          onCommitDraft={annotator.commitDraft}
          onCancelDraft={annotator.cancelDraft}
          onSelectNote={annotator.selectNote}
          onDeleteNote={annotator.deleteNote}
          onClearAll={annotator.clearAll}
          onCopyNotes={() => void annotator.copyNotes()}
          onSaveToStash={() => void annotator.saveToStash()}
          onExit={annotator.exitAnnotating}
        />
      ) : null}
      <TransientToast message={toast} bottomInset={spacing.lg} />
    </View>
  )
}
