import type { MobileNativeChatViewedImage } from './mobile-native-chat-row-overlays'
import { createListenerSet } from '#shared/collections/listener-set'

export type RegisteredViewerImage = {
  id: number
  uri: string
  label: string
  element: Element | null
}

type StoredEntry = RegisteredViewerImage & { order: number }

export type ViewerImageStepState = {
  current: RegisteredViewerImage | null
  previous: RegisteredViewerImage | null
  next: RegisteredViewerImage | null
  index: number
  total: number
}

let nextRegisteredImageId = 1

export function allocateViewerImageId(): number {
  return nextRegisteredImageId++
}

function compareRegisteredEntries(a: StoredEntry, b: StoredEntry): number {
  if (
    a.element &&
    b.element &&
    a.element !== b.element &&
    a.element.isConnected &&
    b.element.isConnected &&
    typeof a.element.compareDocumentPosition === 'function'
  ) {
    const pos = a.element.compareDocumentPosition(b.element)
    if ((pos & 4) !== 0) {
      return -1
    }
    if ((pos & 2) !== 0) {
      return 1
    }
  }
  return a.order - b.order
}

/**
 * Tracks mounted image thumbnails in reading order (DOM document order on web, mount order fallback)
 * without triggering parent re-renders unless a subscriber (an open viewer) is listening.
 */
export class MobileViewerImageSet {
  private readonly entries = new Map<number, StoredEntry>()
  private readonly listeners = new Set<() => void>()
  private orderSeq = 0
  private version = 0

  upsert(entry: RegisteredViewerImage): void {
    const existing = this.entries.get(entry.id)
    if (
      existing &&
      existing.uri === entry.uri &&
      existing.label === entry.label &&
      existing.element === entry.element
    ) {
      return
    }
    this.entries.set(entry.id, {
      ...entry,
      order: existing ? existing.order : ++this.orderSeq
    })
    this.notify()
  }

  remove(id: number): void {
    if (!this.entries.delete(id)) {
      return
    }
    this.notify()
  }

  clear(): void {
    if (this.entries.size === 0) {
      return
    }
    this.entries.clear()
    this.notify()
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getVersion = (): number => this.version

  ordered(): RegisteredViewerImage[] {
    return [...this.entries.values()]
      .sort(compareRegisteredEntries)
      .map(({ id, uri, label, element }) => ({ id, uri, label, element }))
  }

  neighborsOf(activeId: number): ViewerImageStepState {
    const list = this.ordered()
    const index = list.findIndex((item) => item.id === activeId)
    if (index === -1) {
      return { current: null, previous: null, next: null, index: -1, total: list.length }
    }
    return {
      current: list[index]!,
      previous: index > 0 ? list[index - 1]! : null,
      next: index < list.length - 1 ? list[index + 1]! : null,
      index,
      total: list.length
    }
  }

  private notify(): void {
    this.version += 1
    for (const listener of this.listeners) {
      listener()
    }
  }
}

type Entry = { image: MobileNativeChatViewedImage; node: () => unknown }
type Ordered = { compareDocumentPosition: (other: unknown) => number }

const DOCUMENT_POSITION_PRECEDING = 2
const DOCUMENT_POSITION_FOLLOWING = 4

// RN types thumbnails as native handles; in the web shell they are DOM nodes.
function isOrdered(node: unknown): node is Ordered {
  return (
    typeof node === 'object' &&
    node !== null &&
    'compareDocumentPosition' in node &&
    typeof node.compareDocumentPosition === 'function'
  )
}

// The transcript draws top to bottom, so document order is reading order; without nodes, mount order stands.
function byReadingOrder(a: Entry, b: Entry): number {
  const from = a.node()
  const to = b.node()
  if (!isOrdered(from) || !isOrdered(to)) {
    return 0
  }
  const position = from.compareDocumentPosition(to)
  return position & DOCUMENT_POSITION_FOLLOWING
    ? -1
    : position & DOCUMENT_POSITION_PRECEDING
      ? 1
      : 0
}

function sameSlot(a: MobileNativeChatViewedImage, b: MobileNativeChatViewedImage): boolean {
  return a.slot !== undefined && a.slot === b.slot
}

// A redrawn row registers the same occurrence under a new slot; the same file elsewhere in the chat is another occurrence.
function sameOccurrence(a: MobileNativeChatViewedImage, b: MobileNativeChatViewedImage): boolean {
  return a.slot?.row !== undefined && a.slot.row === b.slot?.row && a.slot.source === b.slot.source
}

type MobileNativeChatImagePlace = {
  /** The image as its thumbnail has it now: a host image open while still being read gains its bytes here. */
  current: MobileNativeChatViewedImage
  previous: MobileNativeChatViewedImage | null
  next: MobileNativeChatViewedImage | null
}

export type MobileNativeChatImageSet = {
  add: (image: MobileNativeChatViewedImage, node: () => unknown) => () => void
  subscribe: (onChange: () => void) => () => void
  /** Changes whenever the set does. */
  version: () => number
  /** `image` as drawn now and the images either side of it in reading order, null at an end; null for an image outside the set, even when the same file is drawn elsewhere. */
  place: (image: MobileNativeChatViewedImage) => MobileNativeChatImagePlace | null
  /** `image` as its thumbnail last had it, for a row trimmed while its image is open: bytes that arrived stay on screen. */
  latest: (image: MobileNativeChatViewedImage) => MobileNativeChatViewedImage
  /** The element drawing `image` now, if any does. */
  node: (image: MobileNativeChatViewedImage) => unknown
  /** `image` could not be decoded: it is not stepped to until it loads. */
  fail: (image: MobileNativeChatViewedImage) => void
  /** The viewer loaded `image` after all, so it is stepped to again. */
  recover: (image: MobileNativeChatViewedImage) => void
}

/** The images a transcript has drawn, loaded or still loading, for the viewer to step through. */
export function createMobileNativeChatImageSet(): MobileNativeChatImageSet {
  const entries = new Set<Entry>()
  const listeners = createListenerSet()
  // Keyed by slot, so all are forgotten once no thumbnail or viewer holds the image.
  const latest = new WeakMap<object, MobileNativeChatViewedImage>()
  const undecodable = new WeakMap<object, string>()
  // Which of a row's drawings of one file a slot was, for finding it again after a redraw.
  const nth = new WeakMap<object, number>()
  const failed = (image: MobileNativeChatViewedImage): boolean =>
    image.failed === true ||
    (image.slot !== undefined && image.uri !== null && undecodable.get(image.slot) === image.uri)
  let version = 0
  const changed = (): void => {
    version += 1
    listeners.notify()
  }
  return {
    add: (image, node) => {
      const entry = { image, node }
      entries.add(entry)
      if (image.slot) {
        latest.set(image.slot, image)
      }
      changed()
      return () => {
        entries.delete(entry)
        changed()
      }
    },
    subscribe: listeners.subscribe,
    version: () => version,
    place: (image) => {
      const drawn = [...entries].sort(byReadingOrder).map((entry) => entry.image)
      const drawnNow =
        drawn.find((other) => other === image) ?? drawn.find((other) => sameSlot(other, image))
      const twins = drawn.filter((other) => sameOccurrence(other, drawnNow ?? image))
      if (drawnNow?.slot) {
        nth.set(drawnNow.slot, twins.indexOf(drawnNow))
      }
      const current = drawnNow ?? twins[(image.slot && nth.get(image.slot)) ?? 0]
      if (!current) {
        return null
      }
      // A redraw moved it to another slot: what the asked-for slot last showed is still this.
      if (image.slot) {
        latest.set(image.slot, current)
      }
      // An image that failed to load is not stepped to, but one that fails while open keeps its place so the reader can step away.
      const images = drawn.filter((other) => other === current || !failed(other))
      const at = images.indexOf(current)
      return { current, previous: images[at - 1] ?? null, next: images[at + 1] ?? null }
    },
    latest: (image) => (image.slot && latest.get(image.slot)) ?? image,
    node: (image) => {
      const drawn = [...entries]
      const entry =
        drawn.find((other) => other.image === image) ??
        drawn.find((other) => sameSlot(other.image, image))
      return entry?.node()
    },
    fail: (image) => {
      if (image.slot && image.uri !== null && undecodable.get(image.slot) !== image.uri) {
        undecodable.set(image.slot, image.uri)
        changed()
      }
    },
    recover: (image) => {
      if (image.slot && undecodable.delete(image.slot)) {
        changed()
      }
    }
  }
}
