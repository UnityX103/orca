import {
  filePreviewForPath,
  isRasterImagePath
} from '../../../../src/shared/file-preview/file-preview-kind'
import type { MobileFilePreviewRouteParams } from '../preview/mobile-file-preview-route'
import { MobileChatAttachmentDocumentPreview } from './MobileChatAttachmentDocumentPreview'
import { MobileChatAttachmentFilePreview } from './MobileChatAttachmentFilePreview'
import { MobileChatAttachmentPreview } from './MobileChatAttachmentPreview'
import { mobileChatAttachmentPreviewKind } from './mobile-chat-attachment-document-read'
import { useChatAttachmentMediaNavigation } from './use-chat-attachment-media-navigation'

export function MobileChatAttachmentRoute({ params }: { params: MobileFilePreviewRouteParams }) {
  const { path, effectiveParams, swipe, positionLabel } = useChatAttachmentMediaNavigation(params)
  const kind = mobileChatAttachmentPreviewKind(path)
  if (kind === 'markdown' || kind === 'html') {
    return <MobileChatAttachmentDocumentPreview params={effectiveParams} kind={kind} />
  }
  // React Native's Image draws no SVG, so its markup reads as text; an image whose size can't be
  // checked before decoding (AVIF) gets the no-preview state.
  return kind === 'text' ||
    kind === 'csv' ||
    filePreviewForPath(path)?.mimeType === 'image/svg+xml' ? (
    <MobileChatAttachmentPreview params={effectiveParams} />
  ) : (
    <MobileChatAttachmentFilePreview
      key={path}
      params={effectiveParams}
      kind={kind === 'image' && !isRasterImagePath(path) ? 'none' : kind}
      swipe={swipe}
      positionLabel={positionLabel}
    />
  )
}
