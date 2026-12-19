import { useMemo } from 'react'
import {
  groupNativeChatNotesByFrame,
  NATIVE_CHAT_NOTE_MAX_FRAMES,
  type NativeChatMediaNote
} from './native-chat-media-notes'

export type NotesSnapshot = { notes: NativeChatMediaNote[]; imageSrc?: string }

export function exceedsFrameLimit(
  notes: readonly NativeChatMediaNote[],
  pin: NativeChatMediaNote | null
): boolean {
  return (
    notes.length >= NATIVE_CHAT_NOTE_MAX_FRAMES &&
    groupNativeChatNotesByFrame(pin ? [...notes, pin] : notes).length > NATIVE_CHAT_NOTE_MAX_FRAMES
  )
}

export function notesHistoryTarget(
  entry: NotesSnapshot | undefined,
  state: {
    locked: boolean
    pending: NativeChatMediaNote | null
    initialImageSrc?: string
    edited: boolean
    editingId: string | null
  }
): NotesSnapshot | undefined {
  if (!entry || state.locked || exceedsFrameLimit(entry.notes, state.pending)) {
    return undefined
  }
  const changesImage = state.pending && entry.imageSrc && entry.imageSrc !== state.initialImageSrc
  const losesEdit =
    state.edited && state.editingId && !entry.notes.some((note) => note.id === state.editingId)
  return changesImage || losesEdit ? undefined : entry
}

export function useNotesHistoryMedia(
  past: readonly NotesSnapshot[],
  snapshot: NotesSnapshot,
  future: readonly NotesSnapshot[]
) {
  const imageSources = useMemo(
    () => [...new Set([...past, snapshot, ...future].flatMap((state) => state.imageSrc ?? []))],
    [past, snapshot, future]
  )
  // The video frames Undo or Redo can bring notes back on: their captures are kept too.
  const historyTimes = useMemo(
    () => [
      ...new Set(
        [...past, ...future].flatMap((state) =>
          state.notes.flatMap((note) => (note.time === undefined ? [] : [note.time]))
        )
      )
    ],
    [future, past]
  )
  return { imageSources, historyTimes }
}
