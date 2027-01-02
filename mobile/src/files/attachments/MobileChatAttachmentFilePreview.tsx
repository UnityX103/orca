import { useEffect, useMemo, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import { MobileStateButton } from '../../components/feedback/MobileStateView'
import { useTransientToast } from '../../components/feedback/TransientToast'
import { formatAttachmentPreviewError } from './MobileChatAttachmentPreview'
import { MobileChatAttachmentFileScaffold } from './MobileChatAttachmentFileScaffold'
import {
  chatAttachmentSaveTarget,
  useMobileFileSaveToDevice
} from '../preview/use-mobile-file-save-to-device'
import { useWorkspaceRouteHandoff } from '../../navigation/workspace-route-handoff'
import { useWorkspaceClient } from '../../worktree/execution-hosts/use-workspace-client'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { useRetryOnReadyResource } from '../preview/use-mobile-file-preview-load'
import { chatAttachmentPreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { formatPreviewByteLength } from '../preview/mobile-file-preview-response'
import type { MobileFilePreviewRouteParams } from '../preview/mobile-file-preview-route'
import { MobileMediaPlayback } from '../media/MobileMediaPlayback'
import type { MobileVideoAnnotationContext } from '../media/annotations/mobile-video-notes-state'
import { MobileDocumentPreview } from '../media/MobileDocumentPreview'
import { MobilePanZoomImage } from '../media/presentation/MobilePanZoomImage'
import type { MobileMediaSwipe } from '../media/presentation/mobile-media-swipe'
import {
  MobileChatAttachmentErrorBody,
  MobileChatAttachmentLoadingBody
} from './MobileChatAttachmentStatusBody'
import { isOfficeDocumentMime, mobileFileMediaMime } from '../media/mobile-file-media'
import {
  assertMobileImagePreviewWithinLimits,
  createMobileMediaSink
} from '../media/mobile-media-preview-cache'
import {
  isProgressiveMp4Candidate,
  prepareProgressiveMp4Stream,
  type MobileProgressiveMediaStream
} from '../media/mobile-progressive-media-source'
import {
  TEXT_ATTACHMENT_HOST_UPDATE_ERROR,
  useMobileChatAttachmentReader
} from './mobile-chat-attachment-read'
import {
  attachmentBase64Ranges,
  AttachmentOverSizeLimitError
} from '../../../../src/shared/agent-session/agent-session-attachment-paged-read'
import { attachmentTextChunkSchema } from '../../../../src/shared/attachment-text/attachment-text-source'
import { MAX_FILE_RANGE_READ_BYTES } from '../../../../src/shared/file-content/file-range-read'
import { RASTER_IMAGE_PREVIEW_HEADER_MAX_BYTES } from '../../../../src/shared/file-preview/raster-image-preview-limits'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../../src/shared/agent-session/agent-session-attachments'
import { filePreviewForPath } from '../../../../src/shared/file-preview/file-preview-kind'
import type { NativeChatAttachmentPreviewKind } from '../../../../src/shared/native-chat/attachments/native-chat-attachment-preview-kind'
import { chatTextAttachmentName } from '../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { decodeCanonicalBase64Bytes } from '../../transport/encryption/base64-byte-codec'

const ATTACHMENT_RANGE_CHUNK_BYTES = Math.floor(MAX_FILE_RANGE_READ_BYTES / 3) * 3

type State =
  | { status: 'loading'; bytes: number; total: number }
  | { status: 'ready'; uri?: string; stream?: MobileProgressiveMediaStream; size: number }
  | { status: 'error'; error: unknown }

function isSettledChatAttachmentState(state: State): boolean {
  return (
    state.status === 'ready' ||
    (state.status === 'error' && state.error instanceof AttachmentOverSizeLimitError)
  )
}

export function MobileChatAttachmentFilePreview({
  params,
  kind,
  swipe = null,
  positionLabel = null
}: {
  params: MobileFilePreviewRouteParams
  kind: NativeChatAttachmentPreviewKind
  swipe?: MobileMediaSwipe | null
  positionLabel?: string | null
}) {
  const styles = useThemedStyles(chatAttachmentPreviewStylesSheet)
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const { message: toast, showToast } = useTransientToast()
  const router = useWorkspaceRouteHandoff()
  const { client, state: clientState } = useWorkspaceClient(params.hostId)
  const path = params.absolutePath ?? ''
  const name = chatTextAttachmentName(path)
  const saveTarget = useMemo(
    () => chatAttachmentSaveTarget(path, params.worktreeId),
    [params.worktreeId, path]
  )
  const saveToDevice = useMobileFileSaveToDevice(path, saveTarget, name, showToast)
  const mimeType = filePreviewForPath(path)?.mimeType ?? 'application/octet-stream'
  const viewable = kind === 'image' || kind === 'audio' || kind === 'video'
  const read = useMobileChatAttachmentReader(client, clientState)
  const [attempt, setAttempt] = useState(0)
  const [fullDownloadPath, setFullDownloadPath] = useState<string | null>(null)
  const fallbackSeedRef = useRef<{
    path: string
    size: number
    snapshot: string
    firstBytes: Uint8Array
  } | null>(null)
  const forceFullDownload = fullDownloadPath === path
  const [state, setState] = useState<State>({ status: 'loading', bytes: 0, total: 0 })
  const ready = client !== null && clientState === 'connected'
  const readRef = useRef(read)
  const readyRef = useRef(ready)
  useEffect(() => {
    readRef.current = read
    readyRef.current = ready
  })
  // Keep downloaded attachments across drops; retry when connected again if the load did not settle.
  useRetryOnReadyResource(
    ready && viewable ? read : null,
    isSettledChatAttachmentState(state),
    () => setAttempt((value) => value + 1)
  )
  useEffect(() => {
    if (!viewable) {
      return
    }
    setState({ status: 'loading', bytes: 0, total: 0 })
    if (!readyRef.current) {
      return
    }
    const controller = new AbortController()
    const sink = createMobileMediaSink(path, mimeType)
    let activeStream: MobileProgressiveMediaStream | null = null
    const activeRead = readRef.current
    void (async () => {
      const ATTACHMENT_CHANGED_ERROR = 'Attachment changed while it was loading.'
      const readSnapshotChunk = async (
        snapshot: string,
        offset: number,
        length: number,
        signal: AbortSignal
      ): Promise<Uint8Array> => {
        const reply = attachmentTextChunkSchema.parse(
          await readRef.current({ path, offset, length, expectedSnapshot: snapshot }, signal)
        )
        const bytes = decodeCanonicalBase64Bytes(reply.contentBase64)
        if (
          reply.snapshot !== snapshot ||
          !bytes ||
          bytes.byteLength !== reply.bytesRead ||
          reply.bytesRead !== length
        ) {
          throw new Error(ATTACHMENT_CHANGED_ERROR)
        }
        return bytes
      }
      const finishFromSnapshot = async (
        snapshot: string,
        totalSize: number,
        initialBytes: Uint8Array
      ): Promise<{ uri: string; size: number } | null> => {
        sink.append(initialBytes)
        let offset = initialBytes.byteLength
        if (!controller.signal.aborted) {
          setState({ status: 'loading', bytes: offset, total: totalSize })
        }
        while (offset < totalSize) {
          controller.signal.throwIfAborted()
          const length = Math.min(ATTACHMENT_RANGE_CHUNK_BYTES, totalSize - offset)
          const bytes = await readSnapshotChunk(snapshot, offset, length, controller.signal)
          sink.append(bytes)
          offset += bytes.byteLength
          if (!controller.signal.aborted) {
            setState({ status: 'loading', bytes: offset, total: totalSize })
          }
        }
        return controller.signal.aborted ? null : { uri: sink.finish(), size: totalSize }
      }
      const savedSeed = fallbackSeedRef.current
      fallbackSeedRef.current = null
      if (forceFullDownload && savedSeed && savedSeed.path === path) {
        return finishFromSnapshot(savedSeed.snapshot, savedSeed.size, savedSeed.firstBytes)
      }
      if (
        !forceFullDownload &&
        (kind === 'video' || kind === 'audio') &&
        isProgressiveMp4Candidate(mimeType)
      ) {
        let firstRead: { snapshot: string; size: number; firstBytes: Uint8Array } | null = null
        let stream: MobileProgressiveMediaStream | null = null
        try {
          // First read learns size + snapshot and fetches chunk 0 in one round trip (no 1-byte probe).
          const first = attachmentTextChunkSchema.parse(
            await activeRead(
              { path, offset: 0, length: ATTACHMENT_RANGE_CHUNK_BYTES },
              controller.signal
            )
          )
          if (first.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
            throw new AttachmentOverSizeLimitError()
          }
          const firstBytes = decodeCanonicalBase64Bytes(first.contentBase64)
          const expectedFirstBytes = Math.min(ATTACHMENT_RANGE_CHUNK_BYTES, first.size)
          if (
            !firstBytes ||
            firstBytes.byteLength !== first.bytesRead ||
            first.bytesRead !== expectedFirstBytes ||
            first.eof !== (first.bytesRead === first.size)
          ) {
            throw new Error('Unreadable attachment reply. Try again.')
          }
          if (controller.signal.aborted) {
            return null
          }
          if (first.eof) {
            sink.append(firstBytes)
            return { uri: sink.finish(), size: first.size }
          }
          firstRead = { snapshot: first.snapshot, size: first.size, firstBytes }
          setState({ status: 'loading', bytes: first.bytesRead, total: first.size })
          stream = await prepareProgressiveMp4Stream({
            fileSize: first.size,
            chunkSize: ATTACHMENT_RANGE_CHUNK_BYTES,
            initialChunk0: firstBytes,
            signal: controller.signal,
            readChunk: (offset, length, signal) =>
              readSnapshotChunk(first.snapshot, offset, length, signal)
          })
        } catch (probeError: unknown) {
          const msg = probeError instanceof Error ? probeError.message : ''
          if (
            controller.signal.aborted ||
            probeError instanceof AttachmentOverSizeLimitError ||
            msg === TEXT_ATTACHMENT_HOST_UPDATE_ERROR ||
            (firstRead !== null && msg === ATTACHMENT_CHANGED_ERROR)
          ) {
            throw probeError
          }
          stream = null
        }
        if (controller.signal.aborted) {
          stream?.dispose()
          return null
        }
        if (stream && firstRead) {
          fallbackSeedRef.current = { path, ...firstRead }
          activeStream = stream
          return { stream, size: firstRead.size }
        }
        if (firstRead) {
          return finishFromSnapshot(firstRead.snapshot, firstRead.size, firstRead.firstBytes)
        }
      }
      // An image's dimensions sit in its first bytes; only those are kept to check them.
      const header: Uint8Array[] = []
      let headerBytes = 0
      let size = 0
      // Each range is decoded and handed on as it arrives; no whole-file base64 is ever held.
      for await (const range of attachmentBase64Ranges(
        (request) => activeRead(request, controller.signal),
        path,
        AGENT_SESSION_ATTACHMENT_MAX_BYTES,
        { concurrency: 2, slowRangeMs: 4_000 }
      )) {
        const bytes = decodeCanonicalBase64Bytes(range.base64)
        if (!bytes) {
          throw new Error('Unreadable attachment reply. Try again.')
        }
        sink.append(bytes)
        if (kind === 'image' && headerBytes < RASTER_IMAGE_PREVIEW_HEADER_MAX_BYTES) {
          header.push(bytes)
          headerBytes += bytes.length
        }
        size = range.size
        if (!controller.signal.aborted) {
          setState({ status: 'loading', bytes: range.offset, total: range.size })
        }
      }
      // The header must pass the preview pixel limit before the phone decodes the image.
      if (kind === 'image') {
        assertMobileImagePreviewWithinLimits(header, headerBytes, mimeType)
      }
      if (controller.signal.aborted) {
        return null
      }
      return { uri: sink.finish(), size }
    })().then(
      (ready) => ready && !controller.signal.aborted && setState({ status: 'ready', ...ready }),
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setState({ status: 'error', error })
          // Releases the waiter of a range still in flight.
          controller.abort()
        }
        // Releases the collected bytes, also when the load was already aborted.
        sink.dispose()
      }
    )
    return () => {
      controller.abort()
      activeStream?.dispose()
      sink.dispose()
    }
  }, [attempt, forceFullDownload, kind, mimeType, path, viewable])

  const size = state.status === 'ready' ? state.size : state.status === 'loading' ? state.total : 0
  const type = (/\.([a-z0-9]{1,8})$/i.exec(name)?.[1] ?? 'file').toUpperCase()
  // PDFs and Office files open in the phone's own viewer, which the shell downloads them for.
  const documentKind =
    kind === 'pdf' ? 'pdf' : isOfficeDocumentMime(mobileFileMediaMime(path) ?? '') ? 'office' : null
  let body: React.ReactNode
  if (documentKind) {
    body = <MobileDocumentPreview media={{ attachmentPath: path }} kind={documentKind} />
  } else if (!viewable) {
    body = (
      <View style={styles.state}>
        <Text style={styles.stateText}>
          {t(
            'chat.attachmentPreview.openOnComputer',
            "This file type can't be previewed on the phone. Open {{name}} on your computer.",
            { name }
          )}
        </Text>
        {saveToDevice ? (
          <MobileStateButton
            label={
              saveToDevice.busy
                ? t('files.filePreviewSave.preparing', 'Saving to device…')
                : t('files.filePreviewSave.saveToDevice', 'Save to device')
            }
            onPress={saveToDevice.onPress}
          />
        ) : null}
      </View>
    )
  } else if (state.status === 'error') {
    const error =
      state.error instanceof Error &&
      state.error.message !== TEXT_ATTACHMENT_HOST_UPDATE_ERROR &&
      !(state.error instanceof AttachmentOverSizeLimitError)
        ? formatAttachmentPreviewError(state.error.message, t)
        : state.error
    body = (
      <MobileChatAttachmentErrorBody
        hostId={params.hostId}
        error={error}
        swipe={swipe}
        onRetry={() => setAttempt(attempt + 1)}
      />
    )
  } else if (state.status === 'ready') {
    body =
      kind === 'image' && state.uri ? (
        <View style={styles.imageContainer}>
          <MobilePanZoomImage
            uri={state.uri}
            swipe={swipe}
            onError={() =>
              setState({
                status: 'error',
                error: new Error(t('files.filePreviewScreen.loadFailed', 'Unable to load preview'))
              })
            }
            label={name}
          />
        </View>
      ) : (
        <MobileMediaPlayback
          videoChapters={params.videoChapters}
          key={state.uri ?? `stream-${attempt}`}
          uri={state.uri}
          stream={state.stream}
          mimeType={mimeType}
          title={name}
          shareTarget={saveTarget}
          swipe={swipe}
          annotationContext={
            kind === 'video'
              ? ({
                  client,
                  worktreeId: params.worktreeId || null,
                  mediaPath: name,
                  mediaName: name,
                  requestFullDownload: () => setFullDownloadPath(path)
                } satisfies MobileVideoAnnotationContext)
              : null
          }
          onStreamFallback={() => setFullDownloadPath(path)}
          onStreamError={(message) => setState({ status: 'error', error: new Error(message) })}
          onRetry={() => setAttempt((n) => n + 1)}
        />
      )
  } else if (!ready) {
    body = (
      <View style={styles.state}>
        <Text style={styles.stateText}>{t('common.waitingForHost', 'Waiting for host…')}</Text>
      </View>
    )
  } else {
    body = <MobileChatAttachmentLoadingBody bytes={state.bytes} total={state.total} swipe={swipe} />
  }
  const detailSubtitle = size > 0 ? `${type} · ${formatPreviewByteLength(size, t, locale)}` : type
  return (
    <MobileChatAttachmentFileScaffold
      title={name}
      subtitle={positionLabel ? `${positionLabel} · ${detailSubtitle}` : detailSubtitle}
      onBack={() => router.back()}
      saveToDevice={saveToDevice}
      toast={toast}
    >
      {body}
    </MobileChatAttachmentFileScaffold>
  )
}
