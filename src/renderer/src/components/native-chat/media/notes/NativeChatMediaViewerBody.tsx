import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { NativeChatMediaViewerProps, ViewerActions } from './native-chat-media-viewer-props'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { usePanZoomViewport } from '@/components/editor/viewer-viewport/use-pan-zoom-viewport'
import { type useNativeChatImageFrame, useNotedImage } from '../images/native-chat-image-original'
import { copyableNativeChatImageSrc } from '../images/native-chat-image-copy'
import { imageDownloadName } from '../images/native-chat-image-download'
import { nativeChatMediaViewerFit } from './native-chat-media-viewer-insets'
import { NativeChatMediaViewerPicture } from './NativeChatMediaViewerPicture'
import {
  MEDIA_VIEWER_STAGE_CLASS,
  NativeChatMediaNotesHolder,
  NativeChatMediaViewerDock
} from './NativeChatMediaViewerChrome'
import { NativeChatMediaViewerTopBar } from './NativeChatMediaViewerTopBar'
import { useNativeChatNotesEditor } from './use-native-chat-notes-editor'
import { useNativeChatNotesDelivery } from './use-native-chat-notes-delivery'
import { nativeChatAnnotateReason, notePlacement } from './native-chat-notes-reasons'
import { useNativeChatMediaViewerLayout } from './use-native-chat-media-viewer-narrow'
import {
  useNativeChatVideoAnnotatingStill,
  useNativeChatVideoNotes
} from './video/use-native-chat-video-notes'
import { NativeChatVideoChapters } from './video/NativeChatVideoChapters'
import { NativeChatVideoTransport } from './video/NativeChatVideoTransport'
import { useViewerZoomCommands } from '@/components/editor/viewer-viewport/use-viewer-zoom-commands'
import {
  buildNativeChatMediaViewerStep,
  focusNativeChatMediaViewportSoon,
  handleNativeChatMediaDialogKey,
  handleNativeChatMediaEscape,
  handleNativeChatMediaViewportKey,
  MEDIA_VIEWER_CURSOR_CLASS
} from './native-chat-media-viewport-keys'

const NOOP = (): void => {}

export function NativeChatMediaViewerBody({
  onOpenChange,
  refreshingSrc,
  validatedPreviewSrc: previewSrc,
  onRetryImage,
  onImageRejected,
  title,
  source,
  opener,
  initialNotes,
  offset = 0,
  fallback,
  annotatable = true,
  annotateHidden = false,
  startAnnotating = false,
  onPrevious,
  onNext,
  position,
  imageSet,
  chapters,
  kind = 'image',
  videoTab,
  onOpenInEditor,
  actionsRef,
  picture: { frame, src: currentSrc, imageFailed, stepped: animateSwap, onImageLoaded },
  frozenDockTop,
  onFreezeDockTop
}: NativeChatMediaViewerProps & {
  actionsRef: React.RefObject<ViewerActions | null>
  picture: ReturnType<typeof useNativeChatImageFrame>
  frozenDockTop: number | null
  onFreezeDockTop: (top: number | null) => void
}): React.JSX.Element {
  const editor = useNativeChatNotesEditor({
    notes: initialNotes,
    offset,
    imageSet,
    imageSrc: imageSet ? undefined : frame?.src
  })
  const imageKey = imageSet?.keys[imageSet.index]
  const startWithNotes = Boolean(initialNotes?.length) || (startAnnotating && annotatable)
  const [wantsAnnotating, setAnnotating] = useState(startWithNotes)
  const [panelHidden, setPanelHidden] = useState(false)
  const [dockWidth, setDockWidth] = useState(0)
  const isVideo = kind === 'video'
  const videoContext = isVideo ? (videoTab ? 'tab' : 'chat') : undefined
  const pinned = useNotedImage(currentSrc, refreshingSrc, editor.imageSrc)
  const originalSrc = currentSrc ?? pinned ?? null
  // A preview can fill an empty viewer, never replace a decoded frame for this key.
  const src = editor.imageSrc ?? originalSrc ?? (frame ? null : (previewSrc ?? null))
  const layout = useNativeChatMediaViewerLayout(isVideo)
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null)
  // Set when the close or Clear prompt is answered: it goes on once the answered note is settled.
  const afterPrompt = useRef<'close' | 'clear' | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const menuOpenAtPointerDownRef = useRef(false)
  const t = useTranslate()
  const showPanel = useCallback(() => setPanelHidden(false), [])
  const video = useNativeChatVideoNotes({
    active: isVideo,
    tabPlayer: videoTab?.player,
    src,
    editor,
    // A capture landing after annotating ended (Escape while it ran) places nothing.
    place: (mark, time) => void (annotating && place(mark, time)),
    showPanel
  })
  const broken = src !== null && (isVideo ? video.player.broken : brokenSrc === src)
  const failed = !isVideo && (imageFailed || broken)
  const hasNotes = Boolean(editor.pending || editor.notes.length)
  const canReviewNotes = hasNotes || editor.canUndo
  const keepImage = canReviewNotes || editor.canRedo
  const showFrame = editor.imageSrc
    ? frame?.src === editor.imageSrc
    : !failed || keepImage || frame?.src === previewSrc
  const imageLoaded = showFrame ? frame : null
  const hasUsableOriginal = isVideo || imageLoaded?.src === originalSrc
  // History supplies the notice until recovery, even after Retry or Redo.
  if (!hasUsableOriginal && editor.status?.kind === 'removed') {
    editor.setStatus(null)
  }
  const hasDecoded = useRef(false)
  useLayoutEffect(() => {
    hasDecoded.current = Boolean(frame) || hasDecoded.current
    if (frame && !imageLoaded) {
      onImageLoaded(null)
    } else if (failed && !keepImage && !hasDecoded.current) {
      onImageRejected?.()
    }
  }, [failed, frame, imageLoaded, keepImage, onImageLoaded, onImageRejected])
  const loaded = isVideo ? video.loaded : imageLoaded
  // Phones view sent notes; making notes needs a pointer and a keyboard, so they get no Annotate.
  const phone = window.matchMedia('(pointer: coarse)').matches
  // A video's frames are screen captures, never larger than notes images: its size isn't checked.
  const allowNotes =
    annotatable &&
    (hasUsableOriginal || canReviewNotes || (wantsAnnotating && Boolean(imageLoaded) && !failed))
  const annotateReason =
    video.annotateReason ?? nativeChatAnnotateReason(t, allowNotes, imageLoaded?.size)
  const canAnnotate = annotateReason === null && Boolean(loaded) && !phone && !annotateHidden
  // An image too large to draw on, found once it loads, stays view-only even when opened to annotate.
  const annotating = wantsAnnotating && annotateReason === null
  const placing = annotating && hasUsableOriginal
  const placementReason =
    (canReviewNotes || annotating) && !hasUsableOriginal && !imageSet
      ? notePlacement.locked(t, hasNotes ? originalSrc : null, failed, editor.notes.length === 0)
      : undefined
  // Where the notes panel shows now: beside the picture (wide or compact), as a sheet, or not at all.
  const showNotes = annotating || editor.confirm || editor.status?.kind === 'error'
  const visibleChapters =
    isVideo && !annotating && loaded && video.player.seeksWhole
      ? chapters?.filter(({ time }) => time < video.player.duration)
      : undefined
  const chapterLayout = layout === 'sheet' ? 'sheet' : 'compact'
  const panelShown = visibleChapters?.length
    ? chapterLayout
    : !panelHidden && showNotes
      ? layout
      : null
  const notice = panelShown ? undefined : placementReason
  const { notes } = editor
  // Focus stays on the viewport for keyboard pan, zoom, stepping, and Escape.
  const focusMedia = useCallback(() => viewportRef.current?.focus({ preventScroll: true }), [])
  const { close, resumeClose, saveAndReturn, sendNotes } = useNativeChatNotesDelivery({
    opener,
    videoTab,
    loaded: loaded ?? notes[0]?.image?.loaded ?? null,
    editor,
    title,
    onOpenChange,
    showPanel,
    onRestored: () => setAnnotating(true)
  })
  // A click outside closes through the same guard as Close, never dropping notes without a word.
  const handleScrimClick = useCallback((): void => {
    if (menuOpenAtPointerDownRef.current) {
      menuOpenAtPointerDownRef.current = false
      return
    }
    void close()
  }, [close])
  const fullPanZoom = usePanZoomViewport({
    content: loaded?.size ?? null,
    contain: true,
    ...nativeChatMediaViewerFit(isVideo),
    actualSizeClickZoom: 2,
    zoomedDragPans: !annotating,
    metaWheelZooms: true,
    onClickOutsideContent: !loaded ? undefined : isVideo || annotating ? NOOP : handleScrimClick
  })
  // While a video is annotated it holds still and fitted.
  const still = useNativeChatVideoAnnotatingStill(isVideo && annotating, fullPanZoom, video.player)
  const { panZoom } = still
  // ⌘+ ⌘− ⌘0 zoom here as in Orca's other image viewers.
  useViewerZoomCommands(panZoom, 'popup')
  const { setCanvas, canvasHandlers, cursor, scale, fit, offset: viewOffset } = panZoom
  const imageCursor = !annotating && (cursor === 'zoom-in' || cursor === 'zoom-out')
  const step = buildNativeChatMediaViewerStep({
    position,
    onPrevious,
    onNext,
    editor,
    blockedReason: notePlacement.stepBlocked(t)
  })

  useLayoutEffect(() => {
    if (animateSwap && !isVideo) {
      if (imageSet) {
        fit()
      }
      focusMedia()
    }
  }, [imageKey, imageSet, animateSwap, isVideo, focusMedia, fit])

  useEffect(() => {
    const action = afterPrompt.current
    // While Close holds the notes, an answered Clear waits for them to be released.
    if (action && !editor.hasUnadded && !editor.confirm && !editor.locked) {
      afterPrompt.current = null
      if (action === 'close') {
        void resumeClose()
      } else {
        editor.clear()
        viewportRef.current?.focus({ preventScroll: true })
      }
    }
  }, [resumeClose, editor])

  const leaveAnnotationMode = useCallback((): void => {
    if (editor.hasUnadded) {
      setPanelHidden(false)
      editor.setConfirm({ reason: 'done' })
      return
    }
    editor.closeEditor()
    setAnnotating(false)
  }, [editor])
  const finishAnnotating =
    !isVideo && (editor.notes.length || editor.hasUnadded) ? close : leaveAnnotationMode
  const place: typeof editor.place = (mark, time) => {
    if (imageSet && (!imageKey || !loaded || !canAnnotate)) {
      return false
    }
    setPanelHidden(false)
    return editor.place(
      mark,
      time,
      imageKey && loaded ? { key: imageKey, title, loaded } : undefined
    )
  }

  const startAnnotatingNow = (): void => {
    setAnnotating(true)
    focusNativeChatMediaViewportSoon(viewportRef.current)
  }

  useLayoutEffect(() => {
    actionsRef.current = {
      focusMedia,
      close,
      onEscapeKeyDown: (event) =>
        handleNativeChatMediaEscape(event, {
          editor,
          annotating,
          showPanel,
          focusMedia,
          finishAnnotating,
          close: isVideo ? NOOP : () => void close()
        }),
      onKeyDown: (event) =>
        handleNativeChatMediaDialogKey(event, {
          editor,
          annotating,
          canAnnotate,
          step,
          startAnnotating: startAnnotatingNow,
          finishAnnotating: leaveAnnotationMode,
          togglePanel: () => setPanelHidden((hidden) => !hidden),
          holdSpeed: isVideo && loaded ? video.player.holdSpeed : undefined,
          togglePlay: video.togglePlay,
          seekByKey: video.seekByKey
        })
    }
  })

  // A video's dock stays at the bottom with its playback bar; an image's follows the picture.
  const pictureBottom =
    src && viewOffset && loaded && !isVideo ? viewOffset.y + loaded.size.height * scale : null
  const onPlace = isVideo ? video.placeOnFrame : placing ? place : NOOP

  return (
    <>
      <NativeChatMediaViewerTopBar
        title={title}
        videoContext={videoContext}
        videoTab={videoTab}
        sendNotes={sendNotes}
        retryImage={failed ? onRetryImage : undefined}
        editor={editor}
        onClose={videoContext ? saveAndReturn : () => void close()}
      />
      <div
        className={cn('absolute inset-0', panelShown && MEDIA_VIEWER_STAGE_CLASS[panelShown])}
        onWheelCapture={still.onWheelCapture}
      >
        <div
          ref={(element) => {
            viewportRef.current = element
            setCanvas(element)
          }}
          // A frame capture waits for the picture to lie inside this before reading it.
          data-native-chat-media-viewport=""
          data-native-chat-copy-image-src={copyableNativeChatImageSrc(pinned)}
          onPointerDownCapture={() => {
            onFreezeDockTop(null)
            menuOpenAtPointerDownRef.current = Boolean(
              document.querySelector('[data-native-chat-context-menu][data-state="open"]')
            )
          }}
          {...canvasHandlers}
          tabIndex={0}
          role={placing ? 'application' : undefined}
          aria-label={placing ? notePlacement.label(t) : (placementReason ?? title)}
          onKeyDown={(event) => {
            if (
              handleNativeChatMediaViewportKey(event, {
                panZoom,
                annotating: placing,
                onPlace,
                isVideo,
                stepping: Boolean(step)
              })
            ) {
              event.preventDefault()
              event.stopPropagation()
            }
          }}
          className={cn(
            'relative size-full touch-none overflow-hidden outline-none',
            !annotating && cursor && !imageCursor && MEDIA_VIEWER_CURSOR_CLASS[cursor]
          )}
        >
          <NativeChatMediaViewerPicture
            key={imageKey}
            kind={kind}
            src={src}
            title={title}
            broken={broken}
            view={loaded && viewOffset ? { size: loaded.size, scale, offset: viewOffset } : null}
            className={cn(
              imageCursor && cursor && MEDIA_VIEWER_CURSOR_CLASS[cursor],
              animateSwap && 'media-stage-crossfade'
            )}
            {...video.picture}
            editor={editor}
            annotating={placing}
            onPlace={onPlace}
            onOpenNote={(id) => {
              setAnnotating((wanted) => wanted || canAnnotate)
              setPanelHidden(false)
              editor.open(id)
            }}
            imageLoadedSrc={imageLoaded?.src ?? null}
            onImageLoaded={onImageLoaded}
            onImageError={() => setBrokenSrc(src)}
            fallback={fallback}
          />
        </div>
        <NativeChatMediaViewerDock
          downloadName={imageDownloadName(title, source)}
          src={hasUsableOriginal ? originalSrc : null}
          panZoom={panZoom}
          inVideoTab={!!videoTab}
          annotating={annotating}
          canAnnotate={canAnnotate}
          panelHidden={annotating && panelHidden}
          noteCount={notes.length}
          step={step}
          annotateReason={annotateReason}
          annotateHidden={phone || annotateHidden}
          aboveSheet={panelShown === 'sheet'}
          pictureBottom={pictureBottom}
          frozenTop={frozenDockTop}
          onFreezeTop={onFreezeDockTop}
          onAnnotate={() => (annotating ? finishAnnotating() : startAnnotatingNow())}
          onShowNotes={() => setPanelHidden(false)}
          onOpenInEditor={onOpenInEditor ? () => void close(onOpenInEditor) : undefined}
          zoomLockedReason={still.zoomLockedReason}
          transport={isVideo && loaded ? <NativeChatVideoTransport video={video} /> : null}
          notice={isVideo ? video.notice(annotating, scale) : notice}
          onControlsWidthChange={panelShown === 'wide' ? setDockWidth : undefined}
        />
      </div>
      {visibleChapters?.length ? (
        <NativeChatVideoChapters
          chapters={visibleChapters}
          narrow={layout === 'sheet'}
          video={video}
          onSeek={focusMedia}
        />
      ) : null}
      {!visibleChapters?.length && panelShown ? (
        <NativeChatMediaNotesHolder
          editor={editor}
          videoContext={videoContext}
          layout={panelShown}
          stage={{ panZoom, contentSize: loaded?.size ?? null, dockWidth, hasTransport: isVideo }}
          keepRemovalNotice={!hasUsableOriginal}
          placementReason={placementReason}
          onHide={() => setPanelHidden(true)}
          onConfirmed={(reason) => {
            if (reason === 'close' || reason === 'clear') {
              afterPrompt.current = reason
            } else if (reason === 'done') {
              setAnnotating(false)
            } else {
              focusMedia()
            }
          }}
          onEditorClosed={focusMedia}
        />
      ) : null}
    </>
  )
}
