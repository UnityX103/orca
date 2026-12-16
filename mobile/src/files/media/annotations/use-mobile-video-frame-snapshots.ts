import { useCallback, useEffect, useRef, useState } from 'react'
import {
  nativeChatSameNoteFrame,
  type NativeChatMediaNote
} from '../../../../../src/shared/native-chat/media-notes/media-notes-model'
import { translate } from '../../../i18n/mobile-i18n'
import {
  captureCleanMobileVideoFrame,
  MobileVideoBlankFrameError,
  type CapturedMobileVideoFrame
} from './mobile-video-frame-capture'
import { mobileVideoSnapTime, type MobileVideoAnnotationContext } from './mobile-video-notes-state'

export function useMobileVideoFrameSnapshots({
  context,
  noteTimes,
  setCurrentTime,
  showStatus
}: {
  context: MobileVideoAnnotationContext | null
  noteTimes: readonly number[]
  setCurrentTime: (time: number) => void
  showStatus: (message: string, autoClearMs?: number) => void
}) {
  const [capturing, setCapturing] = useState(false)
  const snapshotsRef = useRef<CapturedMobileVideoFrame[]>([])

  useEffect(
    () => () => {
      snapshotsRef.current = []
    },
    []
  )

  const pruneSnapshots = useCallback(
    (keptNotes: readonly NativeChatMediaNote[], pendingNote: NativeChatMediaNote | null) => {
      const usedTimes = [...keptNotes, ...(pendingNote ? [pendingNote] : [])].flatMap((item) =>
        item.time === undefined ? [] : [item.time]
      )
      snapshotsRef.current = snapshotsRef.current.filter((snap) =>
        usedTimes.some((time) => nativeChatSameNoteFrame(snap.time, time))
      )
    },
    []
  )

  const clearSnapshots = useCallback(() => {
    snapshotsRef.current = []
  }, [])

  const captureForTime = useCallback(
    async (
      element: HTMLVideoElement,
      snappedTime: number
    ): Promise<{ ok: true; frameTime: number } | { ok: false }> => {
      const alreadyCaptured = snapshotsRef.current.some((snap) =>
        nativeChatSameNoteFrame(snap.time, snappedTime)
      )
      if (alreadyCaptured) {
        return { ok: true, frameTime: snappedTime }
      }
      setCapturing(true)
      try {
        const captured = await captureCleanMobileVideoFrame(element)
        const frameTime = mobileVideoSnapTime(captured.time, noteTimes)
        snapshotsRef.current = [
          ...snapshotsRef.current.filter((snap) => !nativeChatSameNoteFrame(snap.time, frameTime)),
          { ...captured, time: frameTime }
        ]
        setCurrentTime(frameTime)
        return { ok: true, frameTime }
      } catch (error) {
        if (error instanceof MobileVideoBlankFrameError && context?.requestFullDownload) {
          showStatus(
            translate(
              'files.videoAnnotate.reloadingForCapture',
              'Switching to full video download for frame capture…'
            ),
            3000
          )
          context.requestFullDownload()
          return { ok: false }
        }
        showStatus(
          translate(
            'files.videoAnnotate.captureTextOnly',
            'Could not capture frame image; annotation text is still available to copy.'
          ),
          3000
        )
        return { ok: true, frameTime: snappedTime }
      } finally {
        setCapturing(false)
      }
    },
    [context, noteTimes, setCurrentTime, showStatus]
  )

  return { capturing, snapshotsRef, pruneSnapshots, clearSnapshots, captureForTime }
}
