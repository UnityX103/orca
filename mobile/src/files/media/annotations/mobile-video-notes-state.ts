import {
  NATIVE_CHAT_NOTE_MAX_FRAMES,
  groupNativeChatNotesByFrame,
  nativeChatNotesText,
  nativeChatSameNoteFrame,
  type NativeChatMediaNote
} from '../../../../../src/shared/native-chat/media-notes/media-notes-model'
import type { MobileClipboardImageRpcSender } from '../../attachments/mobile-clipboard-image-operations'
import type { MobilePromptStashRpcSender } from '../../../session/native-chat/stash/mobile-prompt-stash-operations'

export type MobileVideoAnnotationContext = {
  readonly client: (MobileClipboardImageRpcSender & MobilePromptStashRpcSender) | null
  readonly worktreeId: string | null
  readonly mediaPath: string
  readonly mediaName: string
  readonly requestFullDownload?: () => void
}

export type ContainedRect = {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/** Exact pixel box of an `object-fit: contain` video inside its stage, so marks never land on letterbox bars. */
export function computeContainedVideoRect(
  containerWidth: number,
  containerHeight: number,
  videoWidth: number,
  videoHeight: number
): ContainedRect | null {
  if (containerWidth <= 0 || containerHeight <= 0 || videoWidth <= 0 || videoHeight <= 0) {
    return null
  }
  const scale = Math.min(containerWidth / videoWidth, containerHeight / videoHeight)
  const width = videoWidth * scale
  const height = videoHeight * scale
  return {
    left: (containerWidth - width) / 2,
    top: (containerHeight - height) / 2,
    width,
    height
  }
}

export function mobileVideoNoteTime(currentTime: number): number {
  if (!Number.isFinite(currentTime) || currentTime < 0) {
    return 0
  }
  return Math.round(currentTime * 1000) / 1000
}

export const MOBILE_VIDEO_SNAP_SECONDS = 1 / 30

export function mobileVideoSnapTime(
  time: number,
  noteTimes: readonly number[],
  tolerance = MOBILE_VIDEO_SNAP_SECONDS
): number {
  let best = time
  let distance = tolerance
  for (const at of noteTimes) {
    const gap = Math.abs(at - time)
    if (gap <= distance) {
      best = at
      distance = gap
    }
  }
  return best
}

export function canAddMobileVideoNoteAtTime(
  notes: readonly NativeChatMediaNote[],
  time: number
): boolean {
  const groups = groupNativeChatNotesByFrame(notes)
  if (groups.some((group) => nativeChatSameNoteFrame(group[0]?.time, time))) {
    return true
  }
  return groups.length < NATIVE_CHAT_NOTE_MAX_FRAMES
}

export function formatMobileVideoNotesForClipboard(
  mediaPath: string,
  notes: readonly NativeChatMediaNote[]
): string {
  if (notes.length === 0) {
    return ''
  }
  return nativeChatNotesText(mediaPath, notes, null)
}
