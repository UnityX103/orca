// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { allocateViewerImageId, MobileViewerImageSet } from './mobile-native-chat-image-set'

describe('MobileViewerImageSet', () => {
  it('orders registered images by DOM document position regardless of mount order and clamps ends', () => {
    const root = document.createElement('div')
    const firstEl = document.createElement('div')
    const secondEl = document.createElement('div')
    const thirdEl = document.createElement('div')
    root.append(firstEl, secondEl, thirdEl)
    document.body.append(root)

    try {
      const set = new MobileViewerImageSet()
      const listener = vi.fn()
      const unsubscribe = set.subscribe(listener)

      const id3 = allocateViewerImageId()
      const id1 = allocateViewerImageId()
      const id2 = allocateViewerImageId()
      set.upsert({ id: id3, uri: 'data:image/png;base64,3', label: 'third', element: thirdEl })
      set.upsert({ id: id1, uri: 'data:image/png;base64,1', label: 'first', element: firstEl })
      set.upsert({ id: id2, uri: 'data:image/png;base64,2', label: 'second', element: secondEl })

      expect(set.ordered().map((item) => item.label)).toEqual(['first', 'second', 'third'])

      const atMiddle = set.neighborsOf(id2)
      expect(atMiddle.index).toBe(1)
      expect(atMiddle.total).toBe(3)
      expect(atMiddle.previous?.id).toBe(id1)
      expect(atMiddle.next?.id).toBe(id3)

      expect(set.neighborsOf(id1).previous).toBeNull()
      expect(set.neighborsOf(id3).next).toBeNull()

      set.remove(id2)
      expect(set.neighborsOf(id1).next?.id).toBe(id3)
      expect(listener).toHaveBeenCalledTimes(4)
      unsubscribe()
    } finally {
      root.remove()
    }
  })
})
