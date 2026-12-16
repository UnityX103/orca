import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createNonSecureContextUuid } from '../../../../../src/shared/identifiers/non-secure-context-uuid'
import {
  NATIVE_CHAT_NOTE_MAX_FRAMES,
  groupNativeChatNotesByFrame,
  nativeChatNoteTimeDigits,
  nativeChatSameNoteFrame,
  renumberNativeChatNotes,
  type NativeChatMediaNote,
  type NativeChatNoteMark
} from '../../../../../src/shared/native-chat/media-notes/media-notes-model'
import { translate } from '../../../i18n/mobile-i18n'
import { triggerError, triggerSelection } from '../../../platform/haptics/haptics'
import {
  canAddMobileVideoNoteAtTime,
  computeContainedVideoRect,
  mobileVideoNoteTime,
  mobileVideoSnapTime,
  type MobileVideoAnnotationContext
} from './mobile-video-notes-state'
import { useMobileVideoFrameSnapshots } from './use-mobile-video-frame-snapshots'
import { useMobileVideoNoteDelivery } from './use-mobile-video-note-delivery'
import { useMobileVideoPlaybackSync } from './use-mobile-video-playback-sync'

export function useMobileVideoAnnotator({
  enabled,
  videoRef,
  context
}: {
  enabled: boolean
  videoRef: React.RefObject<HTMLMediaElement | null>
  context: MobileVideoAnnotationContext | null
}) {
  const [annotating, setAnnotating] = useState(false)
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 })
  const [notes, setNotes] = useState<NativeChatMediaNote[]>([])
  const [pending, setPending] = useState<NativeChatMediaNote | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draftText, setDraftText] = useState('')
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const showStatus = useCallback((message: string | null, autoClearMs?: number) => {
    if (statusTimerRef.current !== null) {
      clearTimeout(statusTimerRef.current)
      statusTimerRef.current = null
    }
    setStatusMessage(message)
    if (message && autoClearMs) {
      statusTimerRef.current = setTimeout(() => {
        statusTimerRef.current = null
        setStatusMessage((current) => (current === message ? null : current))
      }, autoClearMs)
    }
  }, [])
  const clearStatus = useCallback(() => showStatus(null), [showStatus])

  useEffect(
    () => () => {
      if (statusTimerRef.current !== null) {
        clearTimeout(statusTimerRef.current)
      }
    },
    []
  )

  const resetDraft = useCallback(() => {
    setPending(null)
    setEditingId(null)
    setDraftText('')
  }, [])

  const noteTimes = useMemo(
    () =>
      groupNativeChatNotesByFrame(notes).flatMap((group) =>
        group[0]?.time === undefined ? [] : [group[0].time]
      ),
    [notes]
  )

  const playback = useMobileVideoPlaybackSync({
    enabled,
    annotating,
    videoRef,
    noteTimes,
    onResetDraft: resetDraft
  })

  const frames = useMobileVideoFrameSnapshots({
    context,
    noteTimes,
    setCurrentTime: playback.setCurrentTime,
    showStatus
  })

  const clearBatch = useCallback(() => {
    setNotes([])
    resetDraft()
    frames.clearSnapshots()
  }, [frames, resetDraft])

  const delivery = useMobileVideoNoteDelivery({
    context,
    notes,
    capturing: frames.capturing,
    snapshotsRef: frames.snapshotsRef,
    videoRef,
    showStatus,
    clearStatus,
    onSavedToStash: clearBatch
  })

  const timeDigits = useMemo(
    () => nativeChatNoteTimeDigits(pending ? [...notes, pending] : notes),
    [notes, pending]
  )

  const visibleNotes = useMemo(
    () =>
      playback.playing
        ? []
        : notes.filter((note) =>
            nativeChatSameNoteFrame(note.time, mobileVideoNoteTime(playback.currentTime))
          ),
    [notes, playback.currentTime, playback.playing]
  )

  const visiblePending = useMemo(
    () =>
      pending &&
      !playback.playing &&
      nativeChatSameNoteFrame(pending.time, mobileVideoNoteTime(playback.currentTime))
        ? pending
        : null,
    [pending, playback.currentTime, playback.playing]
  )

  const overlayRect = useMemo(
    () =>
      playback.videoSize
        ? computeContainedVideoRect(
            stageSize.width,
            stageSize.height,
            playback.videoSize.width,
            playback.videoSize.height
          )
        : null,
    [playback.videoSize, stageSize.height, stageSize.width]
  )

  const enterAnnotating = useCallback(() => {
    playback.pauseAndSync()
    clearStatus()
    setAnnotating(true)
    triggerSelection()
  }, [clearStatus, playback])

  const exitAnnotating = useCallback(() => {
    resetDraft()
    setAnnotating(false)
  }, [resetDraft])

  const placeMark = useCallback(
    async (mark: NativeChatNoteMark) => {
      const element = videoRef.current
      if (!(element instanceof HTMLVideoElement) || frames.capturing || delivery.savingStash) {
        return
      }
      element.pause()
      const snappedTime = mobileVideoSnapTime(mobileVideoNoteTime(element.currentTime), noteTimes)
      if (!canAddMobileVideoNoteAtTime(notes, snappedTime)) {
        triggerError()
        showStatus(
          translate(
            'files.videoAnnotate.frameLimit',
            'Up to {{max}} video frames per annotation batch.',
            { max: NATIVE_CHAT_NOTE_MAX_FRAMES }
          ),
          3000
        )
        return
      }
      const captureResult = await frames.captureForTime(element, snappedTime)
      if (!captureResult.ok) {
        return
      }
      setEditingId(null)
      setPending({
        id: createNonSecureContextUuid(),
        number: notes.length + 1,
        text: '',
        mark,
        time: captureResult.frameTime
      })
      setDraftText('')
      triggerSelection()
    },
    [delivery.savingStash, frames, noteTimes, notes, showStatus, videoRef]
  )

  const commitDraft = useCallback(() => {
    const trimmed = draftText.trim()
    if (!trimmed) {
      return
    }
    if (pending) {
      const nextNotes = renumberNativeChatNotes([...notes, { ...pending, text: trimmed }])
      setNotes(nextNotes)
      resetDraft()
      frames.pruneSnapshots(nextNotes, null)
      triggerSelection()
      return
    }
    if (editingId) {
      setNotes(notes.map((note) => (note.id === editingId ? { ...note, text: trimmed } : note)))
      resetDraft()
      triggerSelection()
    }
  }, [draftText, editingId, frames, notes, pending, resetDraft])

  const cancelDraft = useCallback(() => {
    resetDraft()
    frames.pruneSnapshots(notes, null)
  }, [frames, notes, resetDraft])

  const selectNote = useCallback(
    (note: NativeChatMediaNote) => {
      if (note.time !== undefined) {
        const element = videoRef.current
        if (element) {
          element.pause()
          element.currentTime = note.time
          playback.setCurrentTime(note.time)
        }
      }
      setPending(null)
      setEditingId(note.id)
      setDraftText(note.text)
    },
    [playback, videoRef]
  )

  const selectNoteById = useCallback(
    (id: string) => {
      if (pending?.id === id) {
        return
      }
      const found = notes.find((note) => note.id === id)
      if (found) {
        selectNote(found)
      }
    },
    [notes, pending, selectNote]
  )

  const moveMark = useCallback((id: string, mark: NativeChatNoteMark) => {
    setPending((current) => (current?.id === id ? { ...current, mark } : current))
    setNotes((current) => current.map((note) => (note.id === id ? { ...note, mark } : note)))
  }, [])

  const deleteNote = useCallback(
    (id: string) => {
      const nextNotes = renumberNativeChatNotes(notes.filter((note) => note.id !== id))
      setNotes(nextNotes)
      if (editingId === id) {
        setEditingId(null)
        setDraftText('')
      }
      frames.pruneSnapshots(nextNotes, pending)
      triggerSelection()
    },
    [editingId, frames, notes, pending]
  )

  const clearAll = useCallback(() => {
    clearBatch()
    triggerSelection()
  }, [clearBatch])

  return {
    annotating,
    playing: playback.playing,
    currentTime: playback.currentTime,
    duration: playback.duration,
    notes,
    noteTimes,
    timeDigits,
    visibleNotes,
    visiblePending,
    pending,
    editingId,
    draftText,
    busy: frames.capturing || delivery.savingStash,
    savingStash: delivery.savingStash,
    statusMessage,
    overlayRect,
    canStash: Boolean(context?.client && context.worktreeId),
    setStageSize,
    enterAnnotating,
    exitAnnotating,
    togglePlay: playback.togglePlay,
    seekTo: playback.seekTo,
    stepBy: playback.stepBy,
    placeMark,
    setDraftText,
    commitDraft,
    cancelDraft,
    selectNote,
    selectNoteById,
    moveMark,
    deleteNote,
    clearAll,
    copyNotes: delivery.copyNotes,
    saveToStash: delivery.saveToStash
  }
}
