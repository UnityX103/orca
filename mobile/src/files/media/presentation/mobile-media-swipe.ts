import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { SIDEBAR_SWIPE_OWNER_ATTRIBUTE } from '../../../terminal/document/surface-input/sidebar-swipe-handoff'
import { triggerSelection } from '../../../platform/haptics/haptics'

export const MEDIA_SWIPE_LOCK_SLOP_PX = 12
export const MEDIA_SWIPE_TRIGGER_PX = 56
export const MEDIA_SWIPE_FLICK_MIN_PX = 28
export const MEDIA_SWIPE_FLICK_VELOCITY_PX_PER_MS = 0.35
export const MEDIA_SWIPE_HORIZONTAL_DOMINANCE = 1.4
export const MEDIA_SWIPE_EDGE_RESISTANCE = 0.25
// Native <video controls> scrubber and action buttons sit along the bottom strip of the video box.
export const VIDEO_CONTROLS_GUARD_PX = 72

export type MobileMediaSwipe = {
  onPrevious?: (() => void) | null
  onNext?: (() => void) | null
}

export type MediaSwipeDirection = 'previous' | 'next'

export function hasMobileMediaSwipe(
  swipe: { onPrevious?: unknown; onNext?: unknown } | null | undefined
): boolean {
  return Boolean(swipe && (swipe.onPrevious || swipe.onNext))
}

export function mediaSwipeDampenedOffset(dx: number, swipe: MobileMediaSwipe): number {
  const target = dx > 0 ? swipe.onPrevious : swipe.onNext
  return target ? dx : dx * MEDIA_SWIPE_EDGE_RESISTANCE
}

/** Decide whether a finished horizontal drag should step to the previous or next item. */
export function resolveMediaSwipeAction(
  dx: number,
  dy: number,
  durationMs: number,
  swipe: MobileMediaSwipe | null | undefined
): MediaSwipeDirection | null {
  if (!swipe) {
    return null
  }
  const absX = Math.abs(dx)
  const absY = Math.abs(dy)
  if (absX < MEDIA_SWIPE_FLICK_MIN_PX || absX < absY * MEDIA_SWIPE_HORIZONTAL_DOMINANCE) {
    return null
  }
  const velocity = durationMs > 0 ? absX / durationMs : 0
  const reachedThreshold =
    absX >= MEDIA_SWIPE_TRIGGER_PX || velocity >= MEDIA_SWIPE_FLICK_VELOCITY_PX_PER_MS
  if (!reachedThreshold) {
    return null
  }
  if (dx < 0 && swipe.onNext) {
    return 'next'
  }
  if (dx > 0 && swipe.onPrevious) {
    return 'previous'
  }
  return null
}

export function triggerMediaSwipeDirection(
  direction: MediaSwipeDirection,
  swipe: MobileMediaSwipe
): boolean {
  const action = direction === 'next' ? swipe.onNext : swipe.onPrevious
  if (!action) {
    return false
  }
  triggerSelection()
  action()
  return true
}

export type PanZoomSwipeTrack = {
  pointerId: number
  startX: number
  startY: number
  startAt: number
  axis: 'pending' | 'horizontal' | 'vertical'
}

export function advancePanZoomSwipeTrack(
  track: PanZoomSwipeTrack,
  x: number,
  y: number,
  swipe: MobileMediaSwipe | null | undefined
): number | null {
  const dx = x - track.startX
  const dy = y - track.startY
  const absX = Math.abs(dx)
  const absY = Math.abs(dy)
  if (track.axis === 'pending') {
    if (absX >= MEDIA_SWIPE_LOCK_SLOP_PX && absX >= absY * MEDIA_SWIPE_HORIZONTAL_DOMINANCE) {
      track.axis = 'horizontal'
    } else if (absY >= MEDIA_SWIPE_LOCK_SLOP_PX) {
      track.axis = 'vertical'
    }
  }
  return track.axis === 'horizontal' && swipe ? mediaSwipeDampenedOffset(dx, swipe) : null
}

export function finishPanZoomSwipeTrack(
  track: PanZoomSwipeTrack,
  x: number,
  y: number,
  at: number,
  swipe: MobileMediaSwipe | null | undefined
): boolean {
  if (track.axis === 'vertical' || !swipe) {
    return false
  }
  const direction = resolveMediaSwipeAction(
    x - track.startX,
    y - track.startY,
    Math.max(0, at - track.startAt),
    swipe
  )
  if (direction) {
    triggerMediaSwipeDirection(direction, swipe)
    return true
  }
  return track.axis === 'horizontal'
}

function isInteractiveMediaControlTarget(target: EventTarget | null, clientY: number): boolean {
  if (typeof document !== 'undefined' && document.fullscreenElement != null) {
    return true
  }
  if (!(target instanceof Element)) {
    return false
  }
  if (target.closest('button, input, select, textarea, a, audio')) {
    return true
  }
  const video = target instanceof HTMLVideoElement ? target : target.closest('video')
  if (video) {
    const rect = video.getBoundingClientRect()
    if (rect.height > 0 && clientY >= rect.bottom - VIDEO_CONTROLS_GUARD_PX) {
      return true
    }
  }
  return false
}

type ActiveSwipeTrack = {
  pointerId: number
  startX: number
  startY: number
  startAt: number
  axis: 'pending' | 'horizontal' | 'vertical'
}

export type MobileHorizontalSwipeBinding = {
  handlers: Pick<
    React.HTMLAttributes<HTMLDivElement>,
    'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel'
  >
  offsetX: number
  dragging: boolean
  ownerAttribute: Record<string, string>
}

/**
 * Horizontal swipe switcher for video playback and media loading/error surfaces.
 * Avoids pointer capture until horizontal lock so taps and native <video> controls stay responsive.
 */
export function useMobileHorizontalSwipe(
  swipe: MobileMediaSwipe | null | undefined,
  options?: { guardVideoControls?: boolean }
): MobileHorizontalSwipeBinding {
  const enabled = hasMobileMediaSwipe(swipe)
  const guardVideoControls = options?.guardVideoControls === true
  const swipeRef = useRef(swipe)
  useEffect(() => {
    swipeRef.current = swipe
  })
  const activePointersRef = useRef(new Set<number>())
  const trackRef = useRef<ActiveSwipeTrack | null>(null)
  const [offsetX, setOffsetX] = useState(0)
  const [dragging, setDragging] = useState(false)

  const reset = useCallback(() => {
    trackRef.current = null
    setOffsetX(0)
    setDragging(false)
  }, [])

  const handlers = useMemo<MobileHorizontalSwipeBinding['handlers']>(() => {
    if (!enabled) {
      return {}
    }
    const finish = (event: React.PointerEvent<HTMLDivElement>, commit: boolean): void => {
      activePointersRef.current.delete(event.pointerId)
      const track = trackRef.current
      if (!track || track.pointerId !== event.pointerId) {
        return
      }
      trackRef.current = null
      setOffsetX(0)
      setDragging(false)
      if (!commit || track.axis === 'vertical') {
        return
      }
      const currentSwipe = swipeRef.current
      if (!currentSwipe) {
        return
      }
      const dx = event.clientX - track.startX
      const dy = event.clientY - track.startY
      const direction = resolveMediaSwipeAction(
        dx,
        dy,
        Math.max(0, event.timeStamp - track.startAt),
        currentSwipe
      )
      if (direction) {
        triggerMediaSwipeDirection(direction, currentSwipe)
      }
    }
    return {
      onPointerDown: (event) => {
        activePointersRef.current.add(event.pointerId)
        if (activePointersRef.current.size > 1) {
          reset()
          return
        }
        if (guardVideoControls && isInteractiveMediaControlTarget(event.target, event.clientY)) {
          trackRef.current = null
          return
        }
        trackRef.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          startAt: event.timeStamp,
          axis: 'pending'
        }
      },
      onPointerMove: (event) => {
        const track = trackRef.current
        if (!track || track.pointerId !== event.pointerId) {
          return
        }
        if (activePointersRef.current.size > 1) {
          reset()
          return
        }
        const dx = event.clientX - track.startX
        const dy = event.clientY - track.startY
        const absX = Math.abs(dx)
        const absY = Math.abs(dy)
        if (track.axis === 'pending') {
          if (absX < MEDIA_SWIPE_LOCK_SLOP_PX && absY < MEDIA_SWIPE_LOCK_SLOP_PX) {
            return
          }
          if (absX >= absY * MEDIA_SWIPE_HORIZONTAL_DOMINANCE) {
            track.axis = 'horizontal'
            setDragging(true)
            try {
              event.currentTarget.setPointerCapture(event.pointerId)
            } catch {
              // Synthetic tests or detached targets may not support pointer capture.
            }
          } else {
            track.axis = 'vertical'
            return
          }
        }
        if (track.axis !== 'horizontal') {
          return
        }
        const currentSwipe = swipeRef.current
        if (currentSwipe) {
          setOffsetX(mediaSwipeDampenedOffset(dx, currentSwipe))
        }
      },
      onPointerUp: (event) => finish(event, true),
      onPointerCancel: (event) => finish(event, false)
    }
  }, [enabled, guardVideoControls, reset])

  return {
    handlers,
    offsetX: enabled ? offsetX : 0,
    dragging: enabled ? dragging : false,
    ownerAttribute: enabled ? { [SIDEBAR_SWIPE_OWNER_ATTRIBUTE]: '1' } : {}
  }
}
