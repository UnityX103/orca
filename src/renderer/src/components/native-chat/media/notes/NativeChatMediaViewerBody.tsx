import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { NativeChatMediaViewerProps } from './NativeChatMediaViewer'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { usePanZoomViewport } from '@/components/editor/viewer-viewport/use-pan-zoom-viewport'
import { nativeChatMediaViewerFit } from './native-chat-media-viewer-insets'
import { NativeChatMediaViewerPicture } from './NativeChatMediaViewerPicture'
import {
  NativeChatMediaNotesHolder,
  NativeChatMediaViewerDock,
  NativeChatMediaViewerTopBar
} from './NativeChatMediaViewerChrome'
import { useNativeChatNotesEditor } from './use-native-chat-notes-editor'
import { useNativeChatNotesDelivery } from './use-native-chat-notes-delivery'
import { nativeChatAnnotateReason } from './native-chat-notes-reasons'
import { useNativeChatMediaViewerLayout } from './use-native-chat-media-viewer-narrow'
import type { NativeChatMediaLoaded } from './native-chat-notes-handoff'
import {
  useNativeChatVideoAnnotatingStill,
  useNativeChatVideoNotes
} from './video/use-native-chat-video-notes'
import { NativeChatVideoChapters } from './video/NativeChatVideoChapters'
import { NativeChatVideoTransport } from './video/NativeChatVideoTransport'
import type { ViewerDialogActions } from './NativeChatMediaViewerDialogShell'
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
type ImageLoaded = NativeChatMediaLoaded & { src: string }

export function NativeChatMediaViewerBody({
  onOpenChange,
  src,
  title,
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
  onOpenInEditor,
  actionsRef,
  animateSwap,
  frozenDockTop,
  onFreezeDockTop
}: NativeChatMediaViewerProps & {
  actionsRef: React.RefObject<ViewerDialogActions | null>
  animateSwap: boolean
  frozenDockTop: number | null
  onFreezeDockTop: (top: number | null) => void
}): React.JSX.Element {
  const editor = useNativeChatNotesEditor({ notes: initialNotes ?? [], offset, imageSet })
  const imageKey = imageSet?.keys[imageSet.index]
  const [wantsAnnotating, setAnnotating] = useState(
    Boolean(initialNotes?.length) || (startAnnotating && annotatable)
  )
  const [panelHidden, setPanelHidden] = useState(false)
  const isVideo = kind === 'video'
  const layout = useNativeChatMediaViewerLayout(isVideo)
  const [imageLoaded, setImageLoaded] = useState<ImageLoaded | null>(null)
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null)
  // Set when the close or Clear prompt is answered: it goes on once the answered note is settled.
  const afterPrompt = useRef<'close' | 'clear' | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const menuOpenAtPointerDownRef = useRef(false)
  const t = useTranslate()
  const video = useNativeChatVideoNotes({
    active: isVideo,
    src,
    editor,
    // A capture landing after annotating ended (Escape while it ran) places nothing.
    place: (mark, time) => void (annotating && place(mark, time)),
    showPanel: () => setPanelHidden(false)
  })
  const loaded = isVideo ? video.loaded : imageLoaded?.src === src ? imageLoaded : null
  const broken = src !== null && (isVideo ? video.player.broken : brokenSrc === src)
  // Phones view sent notes; making notes needs a pointer and a keyboard, so they get no Annotate.
  const phone = window.matchMedia('(pointer: coarse)').matches
  // A video's frames are screen captures, never larger than notes images: its size isn't checked.
  const annotateReason =
    video.annotateReason ??
    nativeChatAnnotateReason(t, annotatable, isVideo ? undefined : loaded?.size)
  const canAnnotate = annotateReason === null && Boolean(loaded) && !phone && !annotateHidden
  // An image too large to draw on, found once it loads, stays view-only even when opened to annotate.
  const annotating = wantsAnnotating && annotateReason === null
  const showNotes = wantsAnnotating && (annotating || editor.notes.length > 0) && !panelHidden
  // Where the notes panel shows now: beside the picture (wide or compact), as a sheet, or not at all.
  const visibleChapters =
    isVideo && !annotating && loaded && video.player.seeksWhole
      ? chapters?.filter(({ time }) => time < video.player.duration)
      : undefined
  const chapterLayout = layout === 'sheet' ? 'sheet' : 'compact'
  const panelShown = visibleChapters?.length ? chapterLayout : showNotes ? layout : null
  const { notes } = editor
  // Focus stays on the viewport for keyboard pan, zoom, stepping, and Escape.
  const focusMedia = useCallback(() => {
    viewportRef.current?.focus({ preventScroll: true })
  }, [])
  const resumeAnnotating = useCallback(() => setAnnotating(true), [])
  const showPanel = useCallback(() => setPanelHidden(false), [])
  const { close, resumeClose } = useNativeChatNotesDelivery({
    opener,
    loaded: loaded ?? notes[0]?.image?.loaded ?? null,
    editor,
    title,
    onOpenChange,
    showPanel,
    onRestored: resumeAnnotating
  })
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
  const still = useNativeChatVideoAnnotatingStill(isVideo && annotating, fullPanZoom, video.player)
  const { panZoom } = still
  useViewerZoomCommands(panZoom, 'popup')
  const { setCanvas, canvasHandlers, cursor, scale, fit, offset: viewOffset } = panZoom
  const imageCursor = !annotating && (cursor === 'zoom-in' || cursor === 'zoom-out')
  const step = buildNativeChatMediaViewerStep({
    position,
    onPrevious,
    onNext,
    editor,
    blockedReason: t(
      'components.native-chat.notes.stepBlocked',
      'Finish the current action to switch images'
    )
  })

  useLayoutEffect(() => {
    if (animateSwap && !isVideo) {
      fit()
      focusMedia()
    }
  }, [imageKey, animateSwap, isVideo, focusMedia, fit])

  useEffect(() => {
    const action = afterPrompt.current
    if (!action || editor.hasUnadded || editor.confirm || editor.locked) {
      return
    }
    afterPrompt.current = null
    if (action === 'close') {
      void resumeClose()
    } else {
      editor.clear()
      viewportRef.current?.focus({ preventScroll: true })
    }
  }, [resumeClose, editor])

  const finishAnnotating = useCallback((): void => {
    if (editor.hasUnadded) {
      setPanelHidden(false)
      editor.setConfirm({ reason: 'done' })
      return
    }
    editor.closeEditor()
    setAnnotating(false)
  }, [editor])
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
          finishAnnotating,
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
  const onPlace = isVideo ? video.placeOnFrame : place

  return (
    <>
      <NativeChatMediaViewerTopBar
        title={title}
        noteCount={notes.length}
        onClose={() => void close()}
      />
      <div
        className={cn(
          'absolute inset-0',
          panelShown === 'wide' && 'right-[21.5rem]',
          panelShown === 'compact' && 'right-[260px]',
          panelShown === 'sheet' && 'bottom-[54%]'
        )}
        onWheelCapture={still.onWheelCapture}
      >
        <div
          ref={(element) => {
            viewportRef.current = element
            setCanvas(element)
          }}
          // A frame capture waits for the picture to lie inside this before reading it.
          data-native-chat-media-viewport=""
          onPointerDownCapture={() => {
            onFreezeDockTop(null)
            menuOpenAtPointerDownRef.current = Boolean(
              document.querySelector('[data-native-chat-context-menu][data-state="open"]')
            )
          }}
          {...canvasHandlers}
          tabIndex={0}
          role={annotating ? 'application' : undefined}
          aria-label={
            annotating
              ? t(
                  'components.native-chat.notes.mediaLabel',
                  'Media. Click to pin a spot or drag to box an area; Enter pins the center.'
                )
              : title
          }
          onKeyDown={(event) => {
            if (
              handleNativeChatMediaViewportKey(event, {
                panZoom,
                annotating,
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
            annotating={annotating}
            onPlace={onPlace}
            onOpenNote={(id) => {
              if (canAnnotate) {
                setAnnotating(true)
              }
              setPanelHidden(false)
              editor.open(id)
            }}
            imageLoadedSrc={imageLoaded?.src ?? null}
            onImageLoaded={(next) => setImageLoaded(next)}
            onImageError={() => setBrokenSrc(src)}
            fallback={fallback}
          />
        </div>
        <NativeChatMediaViewerDock
          title={title}
          src={src}
          panZoom={panZoom}
          annotating={annotating}
          canAnnotate={canAnnotate}
          panelHidden={wantsAnnotating && panelHidden}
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
          notice={isVideo ? video.notice(annotating, scale) : undefined}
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
      {showNotes ? (
        <NativeChatMediaNotesHolder
          editor={editor}
          layout={layout}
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
