import { useEffect, useRef, useState, type SyntheticEvent } from 'react'
import { Text, View } from 'react-native'
import { CircleAlert } from 'lucide-react-native'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { onPageAppInactive } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-app-inactive'
import { useFileSharer } from '../../platform/file-sharing/file-sharer'
import { FileShareRefusedError } from '../../platform/file-sharing/file-sharer-contract'
import { triggerError } from '../../platform/haptics/haptics'
import { filePreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { useThemedStyles } from '../../theme/themed-styles'
import { MobileMediaSwipeStage } from './presentation/MobileMediaSwipeStage'
import type { MobileMediaSwipe } from './presentation/mobile-media-swipe'
import type { MobileProgressiveMediaStream } from './mobile-progressive-media-source'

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
  onStreamFallback?: () => void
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
  onStreamFallback,
  onRetry
}: MobileMediaPlaybackProps) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const t = useMobileTranslation()
  const sharer = useFileSharer()
  const mediaRef = useRef<HTMLMediaElement>(null)
  const detachRef = useRef<(() => void) | null>(null)
  const fallbackRef = useRef(onStreamFallback)
  const pendingShareRef = useRef<object | null>(null)
  const sharerRef = useRef(sharer)
  const [failure, setFailure] = useState<PlaybackFailure | null>(null)
  const [sharing, setSharing] = useState(false)
  const [shareError, setShareError] = useState('')
  const isAudio = mimeType.startsWith('audio/')
  // Keep blob: URIs free of media fragments (#t=...): iOS WKWebView fails to resolve blob URLs with fragments.
  const playbackSrc = !stream && uri ? uri : ''

  useEffect(() => {
    sharerRef.current = sharer
    fallbackRef.current = onStreamFallback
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
        onError: (error) =>
          failWith({
            kind: 'playback',
            message: error instanceof Error && error.message ? error.message : undefined,
            details: describeMobileMediaError(undefined, mimeType)
          })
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
    <MobileMediaSwipeStage swipe={swipe} guardVideoControls>
      <View style={styles.videoStage}>
        <video
          {...props}
          playsInline
          style={{ width: '100%', maxHeight: '100%', objectFit: 'contain' }}
        />
      </View>
    </MobileMediaSwipeStage>
  )
}
