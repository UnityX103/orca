import type React from 'react'
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  PanZoomPoint,
  PanZoomSize
} from '../../../../../src/shared/document-preview/pan-zoom-view'
import { useMobilePanZoom, type MobilePanZoom } from './use-mobile-pan-zoom'
import type { MobileMediaSwipe } from './mobile-media-swipe'

vi.mock('../../../navigation/use-back-claim', () => ({ useBackClaim: () => {} }))
vi.mock('../../../platform/haptics/haptics', () => ({ triggerSelection: vi.fn() }))

const viewport = { width: 393, height: 852 }
const content = { width: 1000, height: 3000 }
const insets = { top: 119, right: 0, bottom: 34, left: 0 }

let renderer: ReactTestRenderer | null = null
let panZoom: MobilePanZoom | null = null
let clock = 0

afterEach(() => {
  act(() => renderer?.unmount())
  vi.unstubAllGlobals()
  renderer = null
  panZoom = null
})

function Probe({
  probeContent = content,
  swipe = null
}: {
  probeContent?: PanZoomSize | null
  swipe?: MobileMediaSwipe | null
}): null {
  panZoom = useMobilePanZoom(probeContent, false, insets, swipe)
  return null
}

function mount(options?: {
  probeContent?: PanZoomSize | null
  swipe?: MobileMediaSwipe | null
}): void {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly onResize: () => void) {}
      observe(): void {
        this.onResize()
      }
      disconnect(): void {}
    }
  )
  act(() => {
    renderer = create(createElement(Probe, options))
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only clientWidth and clientHeight of the canvas.
  const canvas = { clientWidth: viewport.width, clientHeight: viewport.height } as HTMLDivElement
  act(() => panZoom?.setCanvas(canvas))
}

function pointer(
  type: string,
  at: PanZoomPoint,
  pointerId = 1
): React.PointerEvent<HTMLDivElement> {
  clock += 50
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these fields of a pointer event.
  return {
    type,
    pointerId,
    clientX: at.x,
    clientY: at.y,
    timeStamp: clock,
    currentTarget: {
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      setPointerCapture: () => {}
    }
  } as unknown as React.PointerEvent<HTMLDivElement>
}

function contentPointAt(at: PanZoomPoint): PanZoomPoint {
  const { offset, scale } = panZoom!
  return { x: (at.x - offset!.x) / scale, y: (at.y - offset!.y) / scale }
}

it('double-tap after a drag at fit zooms around the content under the finger', () => {
  mount()
  const drag = (from: PanZoomPoint, to: PanZoomPoint): void => {
    act(() => panZoom!.handlers.onPointerDown?.(pointer('pointerdown', from)))
    act(() => panZoom!.handlers.onPointerMove?.(pointer('pointermove', to)))
    act(() => panZoom!.handlers.onPointerUp?.(pointer('pointerup', to)))
  }
  const fittedTop = panZoom!.offset!.y
  drag({ x: 196, y: 400 }, { x: 196, y: 600 })
  expect(panZoom!.offset!.y).toBeGreaterThan(fittedTop)

  const tapAt = { x: 196, y: 300 }
  const before = contentPointAt(tapAt)
  drag(tapAt, tapAt)
  drag(tapAt, tapAt)

  expect(panZoom!.scale).toBeGreaterThan(viewport.height / content.height)
  expect(contentPointAt(tapAt).x).toBeCloseTo(before.x)
  expect(contentPointAt(tapAt).y).toBeCloseTo(before.y)
})

it('steps next/previous on horizontal swipe only at fit, never while zoomed, pinching, or scrolling vertically', () => {
  const onPrevious = vi.fn()
  const onNext = vi.fn()
  mount({ swipe: { onPrevious, onNext } })

  const drag = (from: PanZoomPoint, to: PanZoomPoint): void => {
    act(() => panZoom!.handlers.onPointerDown?.(pointer('pointerdown', from)))
    act(() => panZoom!.handlers.onPointerMove?.(pointer('pointermove', to)))
    act(() => panZoom!.handlers.onPointerUp?.(pointer('pointerup', to)))
  }

  // Leftward swipe at fit triggers next; rightward triggers previous.
  drag({ x: 260, y: 400 }, { x: 160, y: 404 })
  expect(onNext).toHaveBeenCalledTimes(1)
  expect(onPrevious).toHaveBeenCalledTimes(0)

  drag({ x: 140, y: 400 }, { x: 240, y: 405 })
  expect(onPrevious).toHaveBeenCalledTimes(1)

  // Mostly vertical drag pans instead of stepping.
  drag({ x: 200, y: 300 }, { x: 220, y: 500 })
  expect(onPrevious).toHaveBeenCalledTimes(1)
  expect(onNext).toHaveBeenCalledTimes(1)

  // Double-tap to zoom in: horizontal drag pans zoomed content and never steps.
  const tapAt = { x: 196, y: 400 }
  drag(tapAt, tapAt)
  drag(tapAt, tapAt)
  expect(panZoom!.scale).toBeGreaterThan(viewport.height / content.height)
  drag({ x: 260, y: 400 }, { x: 120, y: 400 })
  expect(onNext).toHaveBeenCalledTimes(1)

  // Pinch gesture with two pointers never triggers a swipe even after returning to fit.
  drag(tapAt, tapAt)
  drag(tapAt, tapAt)
  act(() => panZoom!.handlers.onPointerDown?.(pointer('pointerdown', { x: 150, y: 400 }, 1)))
  act(() => panZoom!.handlers.onPointerDown?.(pointer('pointerdown', { x: 250, y: 400 }, 2)))
  act(() => panZoom!.handlers.onPointerUp?.(pointer('pointerup', { x: 250, y: 400 }, 2)))
  act(() => panZoom!.handlers.onPointerMove?.(pointer('pointermove', { x: 50, y: 400 }, 1)))
  act(() => panZoom!.handlers.onPointerUp?.(pointer('pointerup', { x: 50, y: 400 }, 1)))
  expect(onNext).toHaveBeenCalledTimes(1)
})

it('allows horizontal swipe even before image dimensions load', () => {
  const onNext = vi.fn()
  mount({ probeContent: null, swipe: { onPrevious: null, onNext } })

  act(() => panZoom!.handlers.onPointerDown?.(pointer('pointerdown', { x: 260, y: 400 })))
  act(() => panZoom!.handlers.onPointerMove?.(pointer('pointermove', { x: 170, y: 402 })))
  act(() => panZoom!.handlers.onPointerUp?.(pointer('pointerup', { x: 170, y: 402 })))
  expect(onNext).toHaveBeenCalledTimes(1)
})
