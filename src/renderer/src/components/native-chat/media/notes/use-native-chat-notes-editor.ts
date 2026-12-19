import { useCallback, useMemo, useRef, useState } from 'react'
import type { NativeChatImageSet, NativeChatNoteImage } from './native-chat-image-notes'
import {
  nativeChatSameNoteMark,
  renumberNativeChatNotes,
  type NativeChatMediaNote,
  type NativeChatNoteMark
} from './native-chat-media-notes'
import {
  exceedsFrameLimit,
  notesHistoryTarget,
  useNotesHistoryMedia,
  type NotesSnapshot
} from './native-chat-notes-history-media'

export type NativeChatNotesConfirm = { reason: 'close' | 'done' | 'replace' | 'cancel' | 'clear' }

export type NativeChatNotesStatus =
  | { kind: 'removed' }
  | { kind: 'frame-limit' }
  | { kind: 'error'; message: string; discard?: () => void; copy?: () => void }

const HISTORY_MAX = 50
const EMPTY_DRAFT = { text: '', edited: false }

let noteSequence = 0
const nextNoteId = (): string => `note-${Date.now().toString(36)}-${(noteSequence += 1)}`

/** One preview owns the notes, draft and undo history across all its images or video frames. */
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
  const [confirm, setConfirm] = useState<NativeChatNotesConfirm | null>(null)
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
  const record = useCallback(() => {
    setPast((current) => [...current.slice(1 - HISTORY_MAX), snapshot])
    setFuture([])
  }, [snapshot])

  const editing = editingId ? (notes.find((note) => note.id === editingId) ?? null) : null
  const text = draftText.trim()
  const hasUnadded = edited && text !== ''

  const closeEditor = useCallback(() => {
    setPending(null)
    setEditingId(null)
    setDraft(EMPTY_DRAFT)
    setConfirm(null)
  }, [])

  const place = useCallback(
    (mark: NativeChatNoteMark, time?: number, image?: NativeChatNoteImage): boolean => {
      if (lockedRef.current) {
        return false
      }
      if (hasUnadded) {
        setConfirm({ reason: 'replace' })
        return false
      }
      const pin = {
        id: nextNoteId(),
        number: offset + notes.length + 1,
        text: '',
        mark,
        ...(image ? { image } : {}),
        ...(time === undefined ? {} : { time })
      }
      if (exceedsFrameLimit(notes, pin)) {
        setStatus({ kind: 'frame-limit' })
        return false
      }
      setStatus(null)
      setEditingId(null)
      setDraft(EMPTY_DRAFT)
      setPending(pin)
      return true
    },
    [hasUnadded, notes, offset]
  )

  const commit = useCallback((): boolean => {
    if (!text || lockedRef.current) {
      return false
    }
    if (pending) {
      record()
      setNotes((current) => [...current, { ...pending, text }])
    } else if (editing && editing.text.trim() !== text) {
      record()
      setNotes((current) => current.map((n) => (n.id === editing.id ? { ...n, text } : n)))
    }
    closeEditor()
    return true
  }, [closeEditor, editing, pending, record, text])

  const selectImage = useCallback(
    (index: number): boolean => {
      if (!imageSet || lockedRef.current || confirm || index < 0 || index >= imageSet.keys.length) {
        return false
      }
      if (hasUnadded) {
        if (!commit()) {
          return false
        }
      } else {
        closeEditor()
      }
      imageSet.select(index)
      return true
    },
    [imageSet, confirm, hasUnadded, commit, closeEditor]
  )

  const open = useCallback(
    (id: string): boolean => {
      const note = notes.find((entry) => entry.id === id)
      if (!note || lockedRef.current) {
        return false
      }
      if (note.image && imageSet && note.image.key !== imageSet.keys[imageSet.index]) {
        if (!selectImage(imageSet.keys.indexOf(note.image.key))) {
          return false
        }
      } else if (hasUnadded) {
        setConfirm({ reason: 'replace' })
        return false
      }
      setPending(null)
      setEditingId(id)
      setDraft({ text: note.text, edited: false })
      return true
    },
    [hasUnadded, notes, imageSet, selectImage]
  )

  const remove = useCallback(
    (id: string) => {
      const at = notes.findIndex((note) => note.id === id)
      if (at === -1 || lockedRef.current) {
        return
      }
      record()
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
    [closeEditor, editingId, notes, offset, record]
  )

  const clear = useCallback(() => {
    if (notes.length === 0 || lockedRef.current) {
      return
    }
    if (hasUnadded) {
      setConfirm({ reason: 'clear' })
      return
    }
    record()
    setNotes([])
    closeEditor()
    setStatus({ kind: 'removed' })
  }, [closeEditor, hasUnadded, notes, record])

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
  return {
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
    confirm,
    setConfirm,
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
    closeEditor,
    remove,
    clear,
    undo,
    redo,
    restore,
    move
  }
}

export type NativeChatNotesEditor = ReturnType<typeof useNativeChatNotesEditor>
