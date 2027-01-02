import { useMemo } from 'react'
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
import { chatAttachmentPreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { formatPreviewByteLength } from '../preview/mobile-file-preview-response'
import type { MobileFilePreviewRouteParams } from '../preview/mobile-file-preview-route'
import { MobileMediaPlayback } from '../media/MobileMediaPlayback'
import type { MobileVideoAnnotationContext } from '../media/annotations/mobile-video-notes-state'
import { MobileDocumentPreview } from '../media/MobileDocumentPreview'
import { MobilePanZoomImage } from '../media/presentation/MobilePanZoomImage'
import type { MobileMediaSwipe } from '../media/presentation/mobile-media-swipe'
import { MobileChatAttachmentErrorBody } from './MobileChatAttachmentStatusBody'
import { isOfficeDocumentMime, mobileFileMediaMime } from '../media/mobile-file-media'
import {
  TEXT_ATTACHMENT_HOST_UPDATE_ERROR,
  useMobileChatAttachmentReader
} from './mobile-chat-attachment-read'
import { AttachmentOverSizeLimitError } from '../../../../src/shared/agent-session/agent-session-attachment-paged-read'
import { filePreviewForPath } from '../../../../src/shared/file-preview/file-preview-kind'
import type { NativeChatAttachmentPreviewKind } from '../../../../src/shared/native-chat/attachments/native-chat-attachment-preview-kind'
import { chatTextAttachmentName } from '../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { MobileMediaDownloadProgress } from '../media/MobileMediaDownloadProgress'
import {
  isPhoneViewableAttachment,
  useMobileChatAttachmentDownload
} from './use-mobile-chat-attachment-download'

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
  const viewable = isPhoneViewableAttachment(kind)
  const read = useMobileChatAttachmentReader(client, clientState)
  const ready = client !== null && clientState === 'connected'
  const { state, attempt, setAttempt, fail, downloadInFull } = useMobileChatAttachmentDownload({
    read,
    ready,
    path,
    kind,
    mimeType
  })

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
              fail(new Error(t('files.filePreviewScreen.loadFailed', 'Unable to load preview')))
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
                  requestFullDownload: downloadInFull
                } satisfies MobileVideoAnnotationContext)
              : null
          }
          onStreamFallback={downloadInFull}
          onStreamError={(message) => fail(new Error(message))}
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
    body = (
      <MobileMediaDownloadProgress
        bytes={state.bytes}
        total={state.total}
        loadingLabel={t('chat.attachmentPreview.loading', 'Loading attachment…')}
      />
    )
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
