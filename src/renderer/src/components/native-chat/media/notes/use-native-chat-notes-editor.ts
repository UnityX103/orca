import { useCallback, useMemo, useRef, useState } from 'react'
import type { NativeChatImageSet, NativeChatNoteImage } from './native-chat-image-notes'
import {
  nativeChatSameNoteMark,
  renumberNativeChatNotes,
  type NativeChatMediaNote,
  type NativeChatNoteMark
} from './native-chat-media-notes'
import { nativeChatNotesWithUnadded } from './native-chat-notes-copy'
import {
  exceedsFrameLimit,
  notesHistoryTarget,
  useNotesHistoryMedia,
  type NotesSnapshot
} from './native-chat-notes-history-media'

export type NativeChatNotesStatus =
  | { kind: 'removed' }
  | { kind: 'frame-limit' }
  /** `discard`: Close's way out when the notes can't go to the message box (closes without them);
   *  `copy` takes their text to the clipboard first, so Discard need not lose them. `asking`:
   *  Discard was pressed, and asks once. */
  | {
      kind: 'error'
      message: string
      discard?: () => void
      copy?: () => void
      asking?: boolean
    }

const HISTORY_MAX = 50
const EMPTY_DRAFT = { text: '', edited: false }

let noteSequence = 0
const nextNoteId = (): string => `note-${Date.now().toString(36)}-${(noteSequence += 1)}`

/** One preview owns the notes, draft and undo history across all its images or video frames.
 *  Leaving the open note any way but its Discard keeps its words. */
export function useNativeChatNotesEditor(initial: {
  notes?: readonly NativeChatMediaNote[]
  imageSet?: NativeChatImageSet
  offset?: number
  imageSrc?: string
}) {
  const [offset] = useState(initial.offset ?? 0)
  const { imageSet } = initial
  const [notes, setNotes] = useState<NativeChatMediaNote[]>(() => [...(initial.notes ?? [])])
  const [pending, setPending] = useState<NativeChatMediaNote | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [{ text: draftText, edited }, setDraft] = useState(EMPTY_DRAFT)
  const [status, setStatus] = useState<NativeChatNotesStatus | null>(null)
  const [past, setPast] = useState<NotesSnapshot[]>([])
  const [future, setFuture] = useState<NotesSnapshot[]>([])
  const lockedRef = useRef(false)
  const [locked, setLockedState] = useState(false)
  const setLocked = useCallback((next: boolean) => {
    lockedRef.current = next
    setLockedState(next)
  }, [])
  // Empty states show the current original. Restoring marks must restore the image they were drawn on.
  const [restoredSrc, setRestoredSrc] = useState<string>()
  if (restoredSrc && !notes.length) {
    setRestoredSrc(undefined)
  }
  const imageSrc = notes.length || pending ? (restoredSrc ?? initial.imageSrc) : undefined
  const snapshot = useMemo(
    () => ({ notes, imageSrc: notes.length ? imageSrc : undefined }),
    [notes, imageSrc]
  )
  const record = useCallback(
    (before?: readonly NativeChatMediaNote[]) => {
      const entry =
        before && before !== snapshot.notes
          ? { notes: [...before], imageSrc: before.length ? imageSrc : undefined }
          : snapshot
      setPast((current) => [...current.slice(1 - HISTORY_MAX), entry])
      setFuture([])
    },
    [imageSrc, snapshot]
  )

  const editing = editingId ? (notes.find((note) => note.id === editingId) ?? null) : null
  const text = draftText.trim()
  // Compared, not only edited: Undo can bring back the very words in the field.
  const hasUnadded = edited && text !== '' && text !== editing?.text.trim()

  const closeEditor = useCallback(() => {
    setPending(null)
    setEditingId(null)
    setDraft(EMPTY_DRAFT)
  }, [])

  const withDraft = useCallback(
    (): readonly NativeChatMediaNote[] =>
      nativeChatNotesWithUnadded({ notes, pending, editing, draftText, hasUnadded }),
    [draftText, editing, hasUnadded, notes, pending]
  )

  /** Closes the open note, keeping its words as a note (an empty new one goes); returns the notes. */
  const keepDraft = useCallback((): readonly NativeChatMediaNote[] => {
    if (lockedRef.current) {
      return notes
    }
    const kept = withDraft()
    if (kept !== notes) {
      record()
      setNotes([...kept])
    }
    closeEditor()
    return kept
  }, [closeEditor, notes, record, withDraft])

  /** Drops the new note; Undo brings its words back. */
  const discardPending = useCallback(() => {
    if (lockedRef.current) {
      return
    }
    if (hasUnadded) {
      record(withDraft())
      setStatus({ kind: 'removed' })
    }
    closeEditor()
  }, [closeEditor, hasUnadded, record, withDraft])

  /** Starts a note on a new mark, keeping the open one. */
  const place = useCallback(
    (mark: NativeChatNoteMark, time?: number, image?: NativeChatNoteImage): boolean => {
      if (lockedRef.current) {
        return false
      }
      const kept = keepDraft()
      const pin = {
        id: nextNoteId(),
        number: offset + kept.length + 1,
        text: '',
        mark,
        ...(image ? { image } : {}),
        ...(time === undefined ? {} : { time })
      }
      if (exceedsFrameLimit(kept, pin)) {
        setStatus({ kind: 'frame-limit' })
        return false
      }
      setStatus(null)
      setPending(pin)
      return true
    },
    [keepDraft, offset]
  )

  const selectImage = useCallback(
    (index: number): boolean => {
      if (!imageSet || lockedRef.current || index < 0 || index >= imageSet.keys.length) {
        return false
      }
      keepDraft()
      imageSet.select(index)
      return true
    },
    [imageSet, keepDraft]
  )

  const open = useCallback(
    (id: string): boolean => {
      if (lockedRef.current) {
        return false
      }
      if (id === pending?.id || id === editingId) {
        return true
      }
      const note = keepDraft().find((entry) => entry.id === id)
      if (!note) {
        return false
      }
      if (note.image && imageSet && note.image.key !== imageSet.keys[imageSet.index]) {
        const targetIndex = imageSet.keys.indexOf(note.image.key)
        if (targetIndex !== -1) {
          imageSet.select(targetIndex)
        }
      }
      setEditingId(id)
      setDraft({ text: note.text, edited: false })
      return true
    },
    [editingId, imageSet, keepDraft, pending?.id]
  )

  /** Adds the open note or saves the change; false when there are no words to keep. */
  const commit = useCallback((): boolean => {
    if (!text || lockedRef.current) {
      return false
    }
    keepDraft()
    return true
  }, [keepDraft, text])

  const remove = useCallback(
    (id: string) => {
      const at = notes.findIndex((note) => note.id === id)
      if (at === -1 || lockedRef.current) {
        return
      }
      // Undo brings back the words as they were typed, not only as last saved.
      record(editingId === id ? withDraft() : undefined)
      setNotes(
        renumberNativeChatNotes(
          notes.filter((note) => note.id !== id),
          offset
        )
      )
      setPending((current) => (current ? { ...current, number: current.number - 1 } : current))
      if (editingId === id) {
        closeEditor()
      }
      setStatus({ kind: 'removed' })
    },
    [closeEditor, editingId, notes, offset, record, withDraft]
  )

  const targetState = { locked, pending, initialImageSrc: initial.imageSrc, edited, editingId }
  const previous = notesHistoryTarget(past.at(-1), targetState)
  const next = notesHistoryTarget(future[0], targetState)
  const removedCount = Math.max(0, (previous?.notes.length ?? 0) - notes.length)

  const applyHistory = useCallback(
    ({ notes: shown, imageSrc: src }: NotesSnapshot) => {
      if (lockedRef.current) {
        return false
      }
      setRestoredSrc(src)
      setNotes(shown)
      setPending((current) => (current ? { ...current, number: offset + shown.length + 1 } : null))
      const restored = editingId && shown.find((note) => note.id === editingId)
      if (editingId && !restored) {
        closeEditor()
      } else if (restored) {
        setDraft((draft) => (draft.edited ? draft : { text: restored.text, edited: false }))
      }
      setStatus(null)
      return true
    },
    [closeEditor, editingId, offset]
  )

  const undo = useCallback((): boolean => {
    if (!previous || !applyHistory(previous)) {
      return false
    }
    setPast(past.slice(0, -1))
    setFuture((current) => [snapshot, ...current])
    return true
  }, [applyHistory, past, previous, snapshot])

  const redo = useCallback((): boolean => {
    if (!next || !applyHistory(next)) {
      return false
    }
    setFuture(future.slice(1))
    setPast((current) => [...current, snapshot])
    return true
  }, [applyHistory, future, next, snapshot])

  const restore = useCallback(
    (held: readonly NativeChatMediaNote[]) => {
      if (exceedsFrameLimit(held, pending)) {
        setStatus({ kind: 'frame-limit' })
        return
      }
      setNotes(renumberNativeChatNotes([...held], offset))
    },
    [offset, pending]
  )

  const move = useCallback(
    (id: string, mark: NativeChatNoteMark) => {
      if (lockedRef.current) {
        return
      }
      setPending((current) => (current?.id === id ? { ...current, mark } : current))
      if (notes.some((note) => note.id === id && !nativeChatSameNoteMark(note.mark, mark))) {
        record()
        setNotes((current) => current.map((note) => (note.id === id ? { ...note, mark } : note)))
      }
    },
    [notes, record]
  )

  // Only typing can revert an edit. Undo may pass through a saved version with the same words.
  const typeDraftText = useCallback(
    (value: string) => {
      if (!lockedRef.current) {
        setDraft({ text: value, edited: value.trim() !== (editing?.text.trim() ?? '') })
      }
    },
    [editing?.text]
  )

  const { imageSources, historyTimes } = useNotesHistoryMedia(past, snapshot, future)
  return useMemo(
    () => ({
      notes,
      imageSet,
      selectImage,
      historyTimes,
      imageSources,
      imageSrc,
      pending,
      editing,
      draftText,
      setDraftText: typeDraftText,
      hasUnadded,
      status,
      setStatus,
      canUndo: past.length > 0,
      canApplyRemovalUndo: removedCount > 0,
      removedCount,
      canRedo: future.length > 0,
      locked,
      setLocked,
      place,
      open,
      commit,
      keepDraft,
      discardPending,
      closeEditor,
      remove,
      undo,
      redo,
      restore,
      move
    }),
    [
      notes,
      imageSet,
      selectImage,
      historyTimes,
      imageSources,
      imageSrc,
      pending,
      editing,
      draftText,
      hasUnadded,
      status,
      past,
      removedCount,
      future,
      locked,
      setLocked,
      typeDraftText,
      redo,
      restore,
      place,
      open,
      commit,
      keepDraft,
      discardPending,
      closeEditor,
      remove,
      undo,
      move
    ]
  )
}

export type NativeChatNotesEditor = ReturnType<typeof useNativeChatNotesEditor>
