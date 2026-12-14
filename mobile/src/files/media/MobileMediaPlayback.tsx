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

export type MobileMediaPlaybackShareTarget = {
  worktreeId: string
  relativePath: string
}

export type MobileMediaPlaybackProps = {
  uri: string
  mimeType: string
  title: string
  shareTarget?: MobileMediaPlaybackShareTarget | null
  swipe?: MobileMediaSwipe | null
}

type PlaybackFailure = {
  kind: 'csp' | 'playback'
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
  mimeType,
  title,
  shareTarget = null,
  swipe = null
}: MobileMediaPlaybackProps) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const t = useMobileTranslation()
  const sharer = useFileSharer()
  const mediaRef = useRef<HTMLMediaElement>(null)
  const pendingShareRef = useRef<object | null>(null)
  const sharerRef = useRef(sharer)
  const [failure, setFailure] = useState<PlaybackFailure | null>(null)
  const [sharing, setSharing] = useState(false)
  const [shareError, setShareError] = useState('')
  const isAudio = mimeType.startsWith('audio/')

  useEffect(() => {
    sharerRef.current = sharer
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

  // Keep blob: URIs free of media fragments (#t=...): iOS WKWebView fails to resolve blob URLs with fragments.
  useEffect(() => {
    const blockedMedia = (event: SecurityPolicyViolationEvent): void => {
      if (event.effectiveDirective === 'media-src') {
        setFailure({ kind: 'csp', details: 'CSP blocked media-src' })
      }
    }
    document.addEventListener('securitypolicyviolation', blockedMedia)
    const media = mediaRef.current
    if (media && media.getAttribute('src') !== uri) {
      media.src = uri
    }
    return () => {
      document.removeEventListener('securitypolicyviolation', blockedMedia)
      if (media) {
        media.pause()
        media.removeAttribute('src')
        media.load()
      }
    }
  }, [uri])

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
      (failure.kind === 'csp'
        ? t(
            'files.fileMediaPreview.updateRequired',
            'Update Orca Mobile to play media in this workspace'
          )
        : t(
            'files.fileMediaPreview.unsupportedCodec',
            'Unable to play this media file. Its codec may not be supported on this device.'
          ))
    return (
      <MobileMediaSwipeStage swipe={swipe}>
        <MobileStateView
          icon={CircleAlert}
          title={t('common.loadError.title', 'Unable to Load')}
          message={message}
          details={failure.details}
          action={
            shareTarget && sharer
              ? {
                  label: sharing
                    ? t('files.fileMediaPreview.preparingShare', 'Preparing to share…')
                    : t('files.fileExplorerRowActions.share', 'Share'),
                  onPress: shareMedia
                }
              : null
          }
        />
      </MobileMediaSwipeStage>
    )
  }

  const handleError = (event: SyntheticEvent<HTMLMediaElement>): void => {
    const details = describeMobileMediaError(event.currentTarget?.error?.code, mimeType)
    setFailure((current) => current ?? { kind: 'playback', details })
  }

  const props = {
    src: uri,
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
