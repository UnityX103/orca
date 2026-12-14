import { describe, expect, it } from 'vitest'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import {
  encodeMobileMediaSiblingsParam,
  parseMobileMediaSiblingsParam
} from '../preview/mobile-file-preview-route'
import {
  isSwipeableMobileMediaPath,
  parentRelativePathOf,
  resolveSessionMediaTabSiblings,
  resolveWorktreeMediaSiblings
} from './mobile-swipeable-media'

describe('mobile-swipeable-media', () => {
  it('classifies raster images and videos while excluding text, audio, and documents', () => {
    expect(isSwipeableMobileMediaPath('shots/01.png')).toBe(true)
    expect(isSwipeableMobileMediaPath('shots/02.JPEG')).toBe(true)
    expect(isSwipeableMobileMediaPath('clips/demo.mp4')).toBe(true)
    expect(isSwipeableMobileMediaPath('clips/capture.MOV')).toBe(true)
    expect(isSwipeableMobileMediaPath('clips/clip.webm')).toBe(true)

    expect(isSwipeableMobileMediaPath('docs/readme.md')).toBe(false)
    expect(isSwipeableMobileMediaPath('docs/spec.pdf')).toBe(false)
    expect(isSwipeableMobileMediaPath('audio/voice.mp3')).toBe(false)
    expect(isSwipeableMobileMediaPath('icons/logo.svg')).toBe(false)
  })

  it('resolves ordered worktree media siblings for both paged directories and legacy cache', () => {
    expect(parentRelativePathOf('TestTemp\\sub\\02.mp4')).toBe('TestTemp/sub')
    expect(parentRelativePathOf('root.png')).toBe('')

    const paged = resolveWorktreeMediaSiblings(
      {
        kind: 'directory',
        total: 5,
        hasMore: false,
        entries: [
          { name: 'notes.md', isDirectory: false },
          { name: 'nested', isDirectory: true },
          { name: 'b_clip.mp4', isDirectory: false },
          { name: 'a_shot.png', isDirectory: false },
          { name: 'c_shot.jpg', isDirectory: false }
        ]
      },
      'TestTemp',
      'TestTemp/b_clip.mp4'
    )
    expect(paged.items.map((item) => item.relativePath)).toEqual([
      'TestTemp/a_shot.png',
      'TestTemp/b_clip.mp4',
      'TestTemp/c_shot.jpg'
    ])
    expect(paged.index).toBe(1)
    expect(paged.previous?.relativePath).toBe('TestTemp/a_shot.png')
    expect(paged.next?.relativePath).toBe('TestTemp/c_shot.jpg')

    const legacy = resolveWorktreeMediaSiblings(
      {
        kind: 'legacy',
        truncated: false,
        cache: {
          shots: {
            entries: [
              { name: '02.mp4', isDirectory: false },
              { name: '01.png', isDirectory: false }
            ]
          }
        }
      },
      'shots',
      'shots/01.png'
    )
    expect(legacy.index).toBe(0)
    expect(legacy.previous).toBeNull()
    expect(legacy.next?.relativePath).toBe('shots/02.mp4')
  })

  it('steps only across open image and video file tabs in session order without wrapping', () => {
    const tabs: MobileSessionTab[] = [
      {
        type: 'terminal',
        id: 't1',
        title: 'zsh',
        terminal: 'term-1',
        isActive: false
      },
      {
        type: 'file',
        id: 'f1',
        title: '01.png',
        filePath: '/repo/01.png',
        relativePath: '01.png',
        mode: 'edit',
        isDirty: false,
        isActive: false
      },
      {
        type: 'file',
        id: 'f2',
        title: 'index.ts',
        filePath: '/repo/index.ts',
        relativePath: 'index.ts',
        mode: 'edit',
        isDirty: false,
        isActive: false
      },
      {
        type: 'file',
        id: 'f3',
        title: 'demo.mp4',
        filePath: '/repo/demo.mp4',
        relativePath: 'demo.mp4',
        mode: 'edit',
        isDirty: false,
        isActive: true
      }
    ]
    const atLast = resolveSessionMediaTabSiblings(tabs, 'f3')
    expect(atLast.items.map((tab) => tab.id)).toEqual(['f1', 'f3'])
    expect(atLast.index).toBe(1)
    expect(atLast.previous?.id).toBe('f1')
    expect(atLast.next).toBeNull()
  })

  it('round-trips mediaSiblings route param and drops singletons or malformed JSON', () => {
    expect(encodeMobileMediaSiblingsParam(['/a.png'])).toBeUndefined()
    const encoded = encodeMobileMediaSiblingsParam(['/a.png', '/b.mp4', '/a.png'])
    expect(encoded).toBeDefined()
    expect(parseMobileMediaSiblingsParam(encoded)).toEqual(['/a.png', '/b.mp4'])
    expect(parseMobileMediaSiblingsParam('{bad')).toEqual([])
  })
})
