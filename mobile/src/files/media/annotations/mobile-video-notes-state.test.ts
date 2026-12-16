import { describe, expect, it } from 'vitest'
import {
  NATIVE_CHAT_NOTE_MAX_FRAMES,
  type NativeChatMediaNote
} from '../../../../../src/shared/native-chat/media-notes/media-notes-model'
import {
  canAddMobileVideoNoteAtTime,
  computeContainedVideoRect,
  formatMobileVideoNotesForClipboard,
  mobileVideoSnapTime
} from './mobile-video-notes-state'

describe('mobile video notes state helpers', () => {
  it('computes exact contained video bounds without letterbox bars', () => {
    expect(computeContainedVideoRect(400, 800, 1920, 1080)).toEqual({
      left: 0,
      top: 287.5,
      width: 400,
      height: 225
    })
    expect(computeContainedVideoRect(800, 400, 1080, 1920)).toEqual({
      left: 287.5,
      top: 0,
      width: 225,
      height: 400
    })
    expect(computeContainedVideoRect(0, 400, 1920, 1080)).toBeNull()
  })

  it('enforces the 8-distinct-frame limit while allowing extra notes on existing frames', () => {
    const notes: NativeChatMediaNote[] = Array.from(
      { length: NATIVE_CHAT_NOTE_MAX_FRAMES },
      (_, i) => ({
        id: `n-${i}`,
        number: i + 1,
        text: `Note ${i + 1}`,
        mark: { kind: 'pin', x: 0.5, y: 0.5 },
        time: i + 1
      })
    )
    expect(canAddMobileVideoNoteAtTime(notes, 3)).toBe(true)
    expect(canAddMobileVideoNoteAtTime(notes, 99)).toBe(false)
  })

  it('snaps nearby timestamps to existing noted frames and formats clipboard copy with relative video path', () => {
    expect(mobileVideoSnapTime(2.01, [2, 5])).toBe(2)
    expect(mobileVideoSnapTime(2.5, [2, 5])).toBe(2.5)
    const text = formatMobileVideoNotesForClipboard('recordings/login-flow.mp4', [
      {
        id: 'a',
        number: 1,
        text: 'Button clips on narrow width',
        mark: { kind: 'box', x: 0.1, y: 0.2, width: 0.3, height: 0.2 },
        time: 2.4
      }
    ])
    expect(text).toBe(
      'Notes on recordings/login-flow.mp4:\nAt 0:02:\n1. Button clips on narrow width'
    )
  })
})
