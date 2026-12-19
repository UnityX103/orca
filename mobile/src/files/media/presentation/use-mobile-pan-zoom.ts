import type React from 'react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  type PanZoomInsets,
  type PanZoomPoint,
  type PanZoomSize,
  type PanZoomView,
  containPanZoomView,
  getFittedPanZoomView,
  getPanZoomFitScale,
  getPanZoomViewOffset,
  panView,
  zoomViewAt
} from '../../../../../src/shared/document-preview/pan-zoom-view'
import { useBackClaim } from '../../../navigation/use-back-claim'
import {
  advancePanZoomSwipeTrack,
  finishPanZoomSwipeTrack,
  hasMobileMediaSwipe,
  type MobileMediaSwipe,
  type PanZoomSwipeTrack
} from './mobile-media-swipe'

const DOUBLE_TAP_MS = 300
const TAP_SLOP_PX = 10
const DOUBLE_TAP_ZOOM = 2.5

export type MobilePanZoomInsets = PanZoomInsets & { topCornerWidth?: number }

type Geometry = {
  content: PanZoomSize
  viewport: PanZoomSize
  fitScale: number
  insets?: PanZoomInsets
}
type Pinch = { mid: PanZoomPoint; distance: number }
type Tap = { at: number; point: PanZoomPoint }

/** In a set of images: what a sideways swipe at fit steps to. Null at that end. */
export type MobilePanZoomSwipe = MobileMediaSwipe

export type MobilePanZoom = {
  setCanvas: (canvas: HTMLDivElement | null) => void
  handlers: Pick<
    React.HTMLAttributes<HTMLDivElement>,
    'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel'
  >
  /** Rendered pixels per content unit; 1 is actual size. */
  scale: number
  offset: PanZoomPoint | null
  /** Live horizontal drag displacement while swiping between sibling media items at fit. */
  swipeOffsetX: number
}

// Rotation can leave a panned view past the new edges, and insets move the fitted one, so contain against the current geometry.
function containedView(view: PanZoomView | null, g: Geometry): PanZoomView {
  return containPanZoomView(view ?? getFittedPanZoomView(g.content), g)
}

function pinchOf(points: PanZoomPoint[]): Pinch {
  const [a, b] = points
  return {
    mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))
  }
}

/** One pointer stream handles pinch, pan, double-tap and gallery swipes, including in Android WebView. */
export function useMobilePanZoom(
  content: PanZoomSize | null,
  upscale: boolean,
  insets?: MobilePanZoomInsets,
  swipe?: MobilePanZoomSwipe | null
): MobilePanZoom {
  const [canvas, setCanvas] = useState<HTMLDivElement | null>(null)
  const [viewport, setViewport] = useState<PanZoomSize | null>(null)
  // null is the fitted view, so it follows the screen through rotation.
  const [manualView, setManualView] = useState<PanZoomView | null>(null)
  const [swipeOffsetX, setSwipeOffsetX] = useState(0)
  const pointers = useRef(new Map<number, PanZoomPoint>())
  const pinch = useRef<Pinch | null>(null)
  const tap = useRef<{ start: PanZoomPoint; moved: boolean } | null>(null)
  const lastTap = useRef<Tap | null>(null)
  const swipeTrack = useRef<PanZoomSwipeTrack | null>(null)
  const hadMultiTouch = useRef(false)
  const swipeEnabled = hasMobileMediaSwipe(swipe)
  // Why a ref: callers pass fresh closures every render, and a step must not rebuild the handlers.
  const swipeRef = useRef(swipe)
  const isZoomedRef = useRef(false)
  useLayoutEffect(() => {
    swipeRef.current = swipe
    // A pinch can shrink past fit. Only zoomed-in images need the horizontal drag to pan.
    isZoomedRef.current = (manualView?.zoom ?? 1) > 1
  })

  const [viewContent, setViewContent] = useState(content)
  if (viewContent?.width !== content?.width || viewContent?.height !== content?.height) {
    setViewContent(content)
    setManualView(null)
    setSwipeOffsetX(0)
  }

  useEffect(() => {
    if (!canvas) {
      return
    }
    // observe() delivers the initial size, so no synchronous measure is needed.
    const observer = new ResizeObserver(() =>
      setViewport({ width: canvas.clientWidth, height: canvas.clientHeight })
    )
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [canvas])

  const geometry = useMemo<Geometry | null>(() => {
    if (!content || !viewport) {
      return null
    }
    let fitScale = getPanZoomFitScale(content, viewport, undefined, upscale)
    if (insets?.topCornerWidth) {
      // A narrow image can extend between the controls. Wider images must fit below them.
      const gap = viewport.width - insets.left - insets.right - 2 * insets.topCornerWidth
      const below = getPanZoomFitScale(content, viewport, 0, upscale, insets)
      fitScale = Math.min(fitScale, Math.max(below, gap / content.width))
    }
    return { content, viewport, fitScale, insets }
  }, [content, viewport, upscale, insets])
  const view = geometry ? containedView(manualView, geometry) : null

  // While zoomed, Back returns to fit; on iOS this also stops the full-screen back swipe from eating a pan.
  useBackClaim(
    manualView && manualView.zoom !== 1
      ? () => {
          setManualView(null)
          return true
        }
      : null
  )

  const handlers = useMemo<MobilePanZoom['handlers']>(() => {
    const local = (event: React.PointerEvent<HTMLDivElement>): PanZoomPoint => {
      const rect = event.currentTarget.getBoundingClientRect()
      return { x: event.clientX - rect.left, y: event.clientY - rect.top }
    }
    const zoomAt = (from: PanZoomView, nextZoom: number, anchor: PanZoomPoint, g: Geometry) =>
      zoomViewAt({ ...g, view: from, nextZoom, anchor, contain: true })
    const toggleZoom = (point: PanZoomPoint, g: Geometry): void => {
      setManualView((current) => {
        // A drag at fit leaves a view at zoom 1; that still counts as fitted, so zoom in from where it sits.
        if (current && current.zoom !== 1) {
          return null
        }
        // Prefer actual size when it is a real step up from fit; otherwise a fixed magnification.
        const actual = 1 / g.fitScale
        return zoomAt(containedView(current, g), actual > 1.5 ? actual : DOUBLE_TAP_ZOOM, point, g)
      })
    }
    const endPointer = (event: React.PointerEvent<HTMLDivElement>): void => {
      pointers.current.delete(event.pointerId)
      pinch.current = pointers.current.size === 2 ? pinchOf([...pointers.current.values()]) : null
      const activeSwipe = swipeTrack.current
      if (activeSwipe && activeSwipe.pointerId === event.pointerId) {
        swipeTrack.current = null
        setSwipeOffsetX(0)
        if (event.type === 'pointerup' && pointers.current.size === 0 && !hadMultiTouch.current) {
          const point = local(event)
          if (
            finishPanZoomSwipeTrack(
              activeSwipe,
              point.x,
              point.y,
              event.timeStamp,
              swipeRef.current
            )
          ) {
            tap.current = null
            hadMultiTouch.current = false
            return
          }
        }
      }
      if (pointers.current.size === 0) {
        hadMultiTouch.current = false
      }
      if (event.type !== 'pointerup' || pointers.current.size > 0 || !tap.current) {
        return
      }
      const { start, moved } = tap.current
      tap.current = null
      if (moved || !geometry) {
        return
      }
      const now = event.timeStamp
      const previous = lastTap.current
      if (
        previous &&
        now - previous.at < DOUBLE_TAP_MS &&
        Math.hypot(start.x - previous.point.x, start.y - previous.point.y) < TAP_SLOP_PX * 3
      ) {
        lastTap.current = null
        toggleZoom(start, geometry)
        return
      }
      lastTap.current = { at: now, point: start }
    }
    return {
      onPointerDown: (event) => {
        // An image that has not loaded has no geometry, yet must still let the reader swipe away.
        if (!geometry && !swipeEnabled) {
          return
        }
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // Synthetic events in tests may omit pointer capture support.
        }
        const point = local(event)
        pointers.current.set(event.pointerId, point)
        // A second finger turns the gesture into a pinch for good.
        if (pointers.current.size > 1) {
          hadMultiTouch.current = true
          swipeTrack.current = null
          setSwipeOffsetX(0)
        } else {
          hadMultiTouch.current = false
          swipeTrack.current =
            swipeEnabled && !isZoomedRef.current
              ? {
                  pointerId: event.pointerId,
                  startX: point.x,
                  startY: point.y,
                  startAt: event.timeStamp,
                  axis: 'pending'
                }
              : null
        }
        tap.current = pointers.current.size === 1 ? { start: point, moved: false } : null
        pinch.current = pointers.current.size === 2 ? pinchOf([...pointers.current.values()]) : null
      },
      onPointerMove: (event) => {
        const last = pointers.current.get(event.pointerId)
        if (!last) {
          return
        }
        const point = local(event)
        pointers.current.set(event.pointerId, point)
        if (
          tap.current &&
          Math.hypot(point.x - tap.current.start.x, point.y - tap.current.start.y) > TAP_SLOP_PX
        ) {
          tap.current.moved = true
        }
        const previousPinch = pinch.current
        if (previousPinch && pointers.current.size === 2 && geometry) {
          const next = pinchOf([...pointers.current.values()])
          pinch.current = next
          setManualView((current) => {
            const from = containedView(current, geometry)
            // Zoom by the spread and carry the content under the old midpoint to the new one.
            return zoomViewAt({
              ...geometry,
              view: from,
              nextZoom: from.zoom * (next.distance / previousPinch.distance),
              anchor: previousPinch.mid,
              target: next.mid,
              contain: true
            })
          })
          return
        }
        if (pointers.current.size !== 1) {
          return
        }
        const activeSwipe = swipeTrack.current
        if (
          activeSwipe &&
          activeSwipe.pointerId === event.pointerId &&
          !hadMultiTouch.current &&
          !isZoomedRef.current
        ) {
          const nextOffset = advancePanZoomSwipeTrack(
            activeSwipe,
            point.x,
            point.y,
            swipeRef.current
          )
          if (nextOffset !== null) {
            setSwipeOffsetX(nextOffset)
            return
          }
        }
        if (!geometry) {
          return
        }
        const delta = { x: point.x - last.x, y: point.y - last.y }
        setManualView((current) => {
          const from = containedView(current, geometry)
          return panView(
            from,
            delta,
            geometry.fitScale * from.zoom,
            geometry.content,
            geometry.viewport,
            geometry.insets
          )
        })
      },
      onPointerUp: endPointer,
      onPointerCancel: endPointer
    }
  }, [geometry, swipeEnabled])

  const scale = geometry && view ? geometry.fitScale * view.zoom : 0
  return {
    setCanvas,
    handlers,
    scale,
    offset: geometry && view ? getPanZoomViewOffset(view, geometry.viewport, scale) : null,
    swipeOffsetX: swipeEnabled ? swipeOffsetX : 0
  }
}
