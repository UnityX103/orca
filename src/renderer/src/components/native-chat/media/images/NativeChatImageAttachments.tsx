import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { cn } from '../../../../lib/class-names'
import { getRuntimeEnvironmentRegistration } from '../../../../runtime/rpc/environment-revisions/runtime-environment-revision'
import { resolveImageAbsolutePath } from '../../../editor/markdown/link-routing/markdown-preview-links'
import { isCommittedAgentSessionAttachmentPath } from '../../../../../../shared/agent-session/agent-session-attachments'
import { useNativeChatVisualOwner } from '../visuals/native-chat-visual-owner'
import { useTranslate } from '../../../../i18n/use-translate'
import { basename } from '../../../../lib/path'
import type { NativeChatBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { useNativeChatFollowedImage } from './native-chat-captured-image'
import { NativeChatMediaViewer } from '../notes/NativeChatMediaViewer'
import {
  nativeChatSentNotesNumberMax,
  type NativeChatNotesSource
} from '../notes/native-chat-media-notes'
import type { RuntimeFileOperationArgs } from '../../../../runtime/files/runtime-file-client-types'
import { copyableNativeChatImageSrc, keepPreviewOpenForChatMenu } from './native-chat-image-copy'
import { isNativeChatPastedImagePath } from '../../../../../../shared/native-chat/attachments/native-chat-image-label'
import { nativeChatImageLabel } from './native-chat-image-label'
import {
  NativeChatGalleryMessageContext,
  useNativeChatGalleryRecord,
  type NativeChatGalleryImage
} from './gallery/native-chat-image-gallery-context'
import {
  classifyRemoteImageRefBlock,
  isApprovedRemoteChatImageUrl
} from '../../../../../../shared/native-chat/media/remote-chat-image-url'
import {
  useIsNativeChatStagedFileInScope,
  useNativeChatStagedScopePaths
} from '../../drafts/native-chat-draft-attachment-staging'
import { NativeChatImageTile } from './NativeChatImageTile'
import {
  ImageLabelChip,
  isStagedTranscriptImage,
  LOCAL_STAGED_IMAGE_CONTEXT,
  renderableImageSource,
  TRANSCRIPT_IMAGE_ACCESS,
  transcriptImageIdentity,
  transcriptImageLocalRawSrc,
  useTranscriptImageSrc,
  type ImageRef
} from './transcript-image-source'

export { NativeChatImageTile }

const NO_OPENER: React.RefObject<Element | null> = { current: null }

/** The media notes are drawn on, read through the same connection as its tile. */
function notesSource(
  block: ImageRef | undefined,
  runtimeContext: RuntimeFileOperationArgs | null | undefined
): NativeChatNotesSource {
  const connectionId = runtimeContext?.connectionId
  const remote = classifyRemoteImageRefBlock(block)
  const url = remote ? remote.url : block?.url
  return {
    ...(block?.path && !remote
      ? { path: block.path, ...(connectionId ? { connectionId } : {}) }
      : {}),
    ...(url ? { url } : {})
  }
}

/** The pan-and-zoom viewer over a message's images: previous and next step through them. */
export function NativeChatImageViewer({
  blocks,
  index,
  onIndexChange,
  runtimeContext,
  stagedScope,
  opener,
  notesOffset = 0
}: {
  blocks: readonly ImageRef[]
  /** The image shown; null when closed. */
  index: number | null
  onIndexChange: (index: number | null) => void
  runtimeContext: RuntimeFileOperationArgs | null | undefined
  stagedScope?: string | null
  /** An element inside the chat, used to find its message box for notes; without one, view only. */
  opener?: React.RefObject<Element | null>
  /** Marks already drawn into these images when they are sent marked copies; new ones follow. */
  notesOffset?: number
}): React.JSX.Element {
  const block = index === null ? undefined : blocks[index]
  const inStagedScope = useIsNativeChatStagedFileInScope(
    block?.path ? stagedScope : null,
    block?.path ?? ''
  )
  const stagedNow = Boolean(block?.path && !block.url?.trim()) && inStagedScope
  const [wasStagedPath, setWasStagedPath] = useState<string | null>(null)
  if (stagedNow && block?.path && wasStagedPath !== block.path) {
    setWasStagedPath(block.path)
  } else if (block === undefined && wasStagedPath !== null) {
    setWasStagedPath(null)
  }
  const stagedExpired = Boolean(block?.path && wasStagedPath === block.path && !stagedNow)
  useEffect(() => {
    if (stagedExpired) {
      onIndexChange(null)
    }
  }, [stagedExpired, onIndexChange])
  const effectiveContext = stagedNow
    ? LOCAL_STAGED_IMAGE_CONTEXT
    : stagedExpired
      ? null
      : runtimeContext
  const read = useTranscriptImageSrc(block, effectiveContext, block !== undefined && !stagedExpired)
  const { displaySrc } = read
  const label = block ? nativeChatImageLabel(block) : ''
  const counts = new Map<string, number>()
  const keys =
    index === null
      ? []
      : blocks.map((item) => {
          const source = item.url?.trim() || item.path || ''
          const occurrence = counts.get(source) ?? 0
          counts.set(source, occurrence + 1)
          return `${occurrence}:${source}`
        })
  return (
    <NativeChatMediaViewer
      open={block !== undefined}
      onOpenChange={(open) => !open && onIndexChange(null)}
      src={displaySrc ?? null}
      title={label}
      source={notesSource(block, effectiveContext)}
      opener={opener ?? NO_OPENER}
      // Web images would need a cross-origin read to draw, so they are view-only.
      annotatable={opener !== undefined && !read.external && !stagedNow}
      annotateHidden={stagedNow}
      offset={notesOffset}
      imageSet={index === null ? undefined : { keys, index, select: onIndexChange }}
      onInteractOutside={keepPreviewOpenForChatMenu}
      copySrc={copyableNativeChatImageSrc(displaySrc)}
      fallback={<ImageLabelChip label={label} />}
    />
  )
}

/** An attachment the gallery can show again later, read the same way its tile reads it. */
function galleryAttachment(
  block: ImageRef,
  runtimeContext: RuntimeFileOperationArgs | null | undefined,
  loadedRemoteUrls: ReadonlySet<string>
): NativeChatGalleryImage | null {
  const source = block.url?.trim() || block.path
  const label = nativeChatImageLabel(block)
  if (!source) {
    return null
  }
  const remote = classifyRemoteImageRefBlock(block)
  if (
    remote &&
    (remote.kind === 'http' ||
      (!loadedRemoteUrls.has(remote.url) && !isApprovedRemoteChatImageUrl(remote.url)))
  ) {
    return null
  }
  if (remote) {
    return { title: label, label, source: { kind: 'url', url: remote.url } }
  }
  if (renderableImageSource(source)) {
    return { title: label, label, source: { kind: 'url', url: source } }
  }
  const rawSrc = transcriptImageLocalRawSrc(block)
  return runtimeContext && rawSrc
    ? {
        title: label,
        label,
        source: {
          kind: 'local',
          rawSrc,
          filePath: block.path ?? source,
          connectionId: runtimeContext.connectionId,
          runtimeContext,
          access: TRANSCRIPT_IMAGE_ACCESS
        }
      }
    : null
}

/** Whether the path the tile reads, after URL parsing drops any query or fragment, is a stored chat file. */
function readsFromChatStore(block: ImageRef): boolean {
  if (block.url?.trim() || !block.path) {
    return false
  }
  const read = resolveImageAbsolutePath(transcriptImageLocalRawSrc(block), block.path)
  return read !== null && isCommittedAgentSessionAttachmentPath(read)
}

/** A sent image is stored with its chat, so when the chat's workspace does not resolve, a chat on
 *  another computer reads its stored images from that computer. Every other image keeps `runtimeContext`. */
function useStoredImageContexts(
  images: readonly ImageRef[],
  runtimeContext: RuntimeFileOperationArgs | null | undefined,
  stagedScope?: string | null
): (block: ImageRef | undefined) => RuntimeFileOperationArgs | null | undefined {
  const stagedPaths = useNativeChatStagedScopePaths(stagedScope)
  const target = useNativeChatVisualOwner()?.target
  const environmentId =
    runtimeContext === null && target?.kind === 'environment' ? target.environmentId : null
  // The revision the resolved context will carry, so a workspace row arriving later keeps each image's
  // cache key: a paired server's pairing, none for a shared agent's host.
  const revision =
    environmentId === null ? undefined : getRuntimeEnvironmentRegistration(environmentId)?.revision
  const stored = useMemo<RuntimeFileOperationArgs | null>(
    () =>
      environmentId === null
        ? null
        : {
            target: { kind: 'environment', environmentId },
            worktreeId: null,
            worktreePath: null,
            ...(revision === undefined ? {} : { expectedEnvironmentPairingRevision: revision })
          },
    [environmentId, revision]
  )
  const [seenStaged] = useState(() => new Set<string>())
  for (const block of images) {
    if (isStagedTranscriptImage(block, stagedPaths) && block.path) {
      seenStaged.add(block.path)
    }
  }
  const storedImages = stored ? new Set(images.filter(readsFromChatStore)) : null
  return (block) => {
    if (isStagedTranscriptImage(block, stagedPaths)) {
      return LOCAL_STAGED_IMAGE_CONTEXT
    }
    if (stagedScope && block?.path && !block.url?.trim() && seenStaged.has(block.path)) {
      return null
    }
    if (stored && block && storedImages?.has(block)) {
      return stored
    }
    return runtimeContext
  }
}

export function NativeChatImageAttachments({
  blocks,
  runtimeContext,
  stagedScope,
  enablePreview: enablePreviewProp,
  className
}: {
  blocks: NativeChatBlock[]
  runtimeContext?: RuntimeFileOperationArgs | null
  stagedScope?: string | null
  /** Callers without an image owner get label-only chips. */
  enablePreview?: boolean
  className?: string
}): React.JSX.Element | null {
  const enablePreview = enablePreviewProp ?? runtimeContext !== undefined
  const t = useTranslate()
  const [loadedRemoteUrls, setLoadedRemoteUrls] = useState<ReadonlySet<string>>(() => new Set())
  const markRemoteLoaded = (url: string): void => {
    setLoadedRemoteUrls((current) => (current.has(url) ? current : new Set([...current, url])))
  }
  const images = blocks.filter((block) => block.type === 'image-ref')
  const contextOf = useStoredImageContexts(images, runtimeContext, stagedScope)
  const isImageViewable = (block: ImageRef): boolean => {
    const remote = classifyRemoteImageRefBlock(block)
    return (
      !remote ||
      (remote.kind === 'https' &&
        (loadedRemoteUrls.has(remote.url) || isApprovedRemoteChatImageUrl(remote.url)))
    )
  }
  // Keep original block identities stable so useNativeChatFollowedImage does not loop on open.
  const viewableImages = images.filter(isImageViewable)
  // The image open in this message's viewer, followed by identity as the message's images change.
  const [viewing, setViewing] = useNativeChatFollowedImage(viewableImages)
  const group = useRef<HTMLDivElement>(null)
  const galleryMessageId = useContext(NativeChatGalleryMessageContext)
  // Only images a tile can show join, so a label chip never becomes a step.
  const shown = enablePreview
    ? images.flatMap((block) => {
        const image = galleryAttachment(block, contextOf(block), loadedRemoteUrls)
        return image ? [{ block, image }] : []
      })
    : []
  const notesOffset =
    images.length > 0
      ? nativeChatSentNotesNumberMax(
          blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
        )
      : 0
  const gallery = useNativeChatGalleryRecord(
    group,
    galleryMessageId && shown.length > 0
      ? {
          kind: 'group',
          messageId: galleryMessageId,
          blocks: shown.map(({ block }) => block),
          images: shown.map(({ image, block }) =>
            isStagedTranscriptImage(block, stagedScope) ? { ...image, viewOnly: true } : image
          ),
          notesOffset
        }
      : null
  )
  if (images.length === 0) {
    return null
  }
  const imageKeyCounts = new Map<string, number>()
  const nextImageKey = (image: ImageRef, extra = ''): { key: string; label: string } => {
    const label =
      image.alt ??
      image.path ??
      image.url ??
      t('components.native-chat.transcript.imageFallback', 'Image')
    const base = `${label}-${image.url ?? ''}-${image.path ?? ''}`
    const occurrence = imageKeyCounts.get(base) ?? 0
    imageKeyCounts.set(base, occurrence + 1)
    return { key: `${base}${extra}-${occurrence}`, label }
  }
  if (!enablePreview) {
    return (
      <div className={cn('mb-2 flex flex-wrap gap-1.5', className)}>
        {images.map((image) => {
          const { key, label } = nextImageKey(image)
          const name =
            image.path && isNativeChatPastedImagePath(image.path)
              ? t('components.native-chat.composer.pastedImageLabel', 'Pasted image')
              : image.path
                ? basename(image.path)
                : label
          return <ImageLabelChip key={key} label={name} title={label} />
        })}
      </div>
    )
  }
  return (
    <div
      ref={group}
      data-native-chat-gallery-item={gallery ? '' : undefined}
      className={cn('mb-2 flex flex-wrap gap-1.5', className)}
    >
      {images.map((image) => {
        const { key } = nextImageKey(image, `-${transcriptImageIdentity(image, contextOf(image))}`)
        const remote = classifyRemoteImageRefBlock(image)
        return (
          <NativeChatImageTile
            key={key}
            block={image}
            runtimeContext={contextOf(image)}
            remoteLoaded={
              remote
                ? loadedRemoteUrls.has(remote.url) || isApprovedRemoteChatImageUrl(remote.url)
                : false
            }
            onRemoteImageLoaded={markRemoteLoaded}
            onOpen={() => {
              if (!(group.current && gallery?.tryOpen(group.current, image))) {
                const viewableIndex = viewableImages.indexOf(image)
                if (viewableIndex !== -1) {
                  setViewing(viewableIndex)
                }
              }
            }}
          />
        )
      })}
      <NativeChatImageViewer
        blocks={viewableImages}
        index={viewing}
        onIndexChange={setViewing}
        runtimeContext={contextOf(viewing === null ? undefined : viewableImages[viewing])}
        stagedScope={stagedScope}
        opener={group}
        notesOffset={notesOffset}
      />
    </div>
  )
}
