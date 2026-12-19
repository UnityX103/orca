import { useEffect, useRef, useState, type SyntheticEvent } from 'react'
import { Pressable, Text, View } from 'react-native'
import { CircleAlert, Highlighter } from 'lucide-react-native'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { onPageAppInactive } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-app-inactive'
import { useFileSharer } from '../../platform/file-sharing/file-sharer'
import { FileShareRefusedError } from '../../platform/file-sharing/file-sharer-contract'
import { triggerError } from '../../platform/haptics/haptics'
import { filePreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { pressedStyle, radii, spacing } from '../../theme/mobile-theme'
import { MobileMediaSwipeStage } from './presentation/MobileMediaSwipeStage'
import type { MobileMediaSwipe } from './presentation/mobile-media-swipe'
import type { MobileProgressiveMediaStream } from './mobile-progressive-media-source'
import type { MobileVideoAnnotationContext } from './annotations/mobile-video-notes-state'
import { useMobileVideoAnnotator } from './annotations/use-mobile-video-annotator'
import { MobileVideoChapters } from './annotations/MobileVideoChapters'
import { MobileVideoMarkOverlay } from './annotations/MobileVideoMarkOverlay'
import { MobileVideoAnnotatorPanel } from './annotations/MobileVideoAnnotatorPanel'

export type MobileMediaPlaybackShareTarget = {
  worktreeId: string
  relativePath: string
}

export type MobileMediaPlaybackProps = {
  uri?: string
  stream?: MobileProgressiveMediaStream
  mimeType: string
  title: string
  shareTarget?: MobileMediaPlaybackShareTarget | null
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
  swipe = null,
  videoChapters,
  annotationContext = null,
  onStreamFallback,
  onStreamError,
  onRetry
}: MobileMediaPlaybackProps) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const sharer = useFileSharer()
  const mediaRef = useRef<HTMLMediaElement>(null)
  const detachRef = useRef<(() => void) | null>(null)
  const fallbackRef = useRef(onStreamFallback)
  const streamErrorRef = useRef(onStreamError)
  const pendingShareRef = useRef<object | null>(null)
  const sharerRef = useRef(sharer)
  const [failure, setFailure] = useState<PlaybackFailure | null>(null)
  const [sharing, setSharing] = useState(false)
  const [shareError, setShareError] = useState('')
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
    sharerRef.current = sharer
    fallbackRef.current = onStreamFallback
    streamErrorRef.current = onStreamError
  })

  useEffect(() => {
    const cancelPendingShare = () => {
      if (pendingShareRef.current) {
        pendingShareRef.current = null
        setSharing(false)
        sharerRef.current?.cancel()
      }
    }
    const stopInactive = onPageAppInactive(cancelPendingShare)
    return () => {
      stopInactive()
      cancelPendingShare()
    }
  }, [])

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

  const shareMedia = () => {
    if (!sharer || !shareTarget || pendingShareRef.current) {
      return
    }
    const attempt = {}
    pendingShareRef.current = attempt
    setSharing(true)
    setShareError('')
    void sharer.share(shareTarget).then(
      () => {
        if (pendingShareRef.current === attempt) {
          pendingShareRef.current = null
          setSharing(false)
        }
      },
      (error: unknown) => {
        if (pendingShareRef.current !== attempt) {
          return
        }
        pendingShareRef.current = null
        setSharing(false)
        triggerError()
        setShareError(
          error instanceof FileShareRefusedError
            ? error.message
            : t('files.fileExplorerRowActions.shareFailed', "Couldn't share {{name}}", {
                name: title
              })
        )
      }
    )
  }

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
    const action =
      shareTarget && sharer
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
          {canAnnotateVideo && !annotator.annotating ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('files.videoAnnotate.annotate', 'Annotate video')}
              onPress={annotator.enterAnnotating}
              style={({ pressed }) => [
                {
                  position: 'absolute',
                  top: spacing.md,
                  right: spacing.md,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  paddingHorizontal: spacing.md,
                  paddingVertical: 7,
                  borderRadius: radii.pill,
                  backgroundColor: 'rgba(18, 18, 20, 0.78)',
                  borderWidth: 1,
                  borderColor: 'rgba(255, 255, 255, 0.18)',
                  zIndex: 6
                },
                pressed && pressedStyle
              ]}
            >
              <Highlighter size={14} color={colors.onAccent} strokeWidth={2.2} />
              <Text style={{ fontSize: 13, fontWeight: '600', color: colors.onAccent }}>
                {annotator.notes.length > 0
                  ? `${t('files.videoAnnotate.annotateShort', 'Annotate')} (${annotator.notes.length})`
                  : t('files.videoAnnotate.annotateShort', 'Annotate')}
              </Text>
            </Pressable>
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
    </View>
  )
}
