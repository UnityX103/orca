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
