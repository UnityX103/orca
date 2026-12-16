import { useCallback, useEffect, useState } from 'react'
import { mobileVideoSnapTime } from './mobile-video-notes-state'

export function useMobileVideoPlaybackSync({
  enabled,
  annotating,
  videoRef,
  noteTimes,
  onResetDraft
}: {
  enabled: boolean
  annotating: boolean
  videoRef: React.RefObject<HTMLMediaElement | null>
  noteTimes: readonly number[]
  onResetDraft: () => void
}) {
  const [playing, setPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [videoSize, setVideoSize] = useState<{ width: number; height: number } | null>(null)

  useEffect(() => {
    if (!enabled) {
      return
    }
    const element = videoRef.current
    if (!element || !(element instanceof HTMLVideoElement)) {
      return
    }
    const syncMetadata = (): void => {
      setDuration(Number.isFinite(element.duration) ? element.duration : 0)
      if (element.videoWidth > 0 && element.videoHeight > 0) {
        setVideoSize({ width: element.videoWidth, height: element.videoHeight })
      }
    }
    const syncTime = (): void => setCurrentTime(element.currentTime || 0)
    const onPlay = (): void => setPlaying(true)
    const onPause = (): void => {
      setPlaying(false)
      setCurrentTime(element.currentTime || 0)
    }
    syncMetadata()
    syncTime()
    setPlaying(!element.paused)
    element.addEventListener('loadedmetadata', syncMetadata)
    element.addEventListener('durationchange', syncMetadata)
    element.addEventListener('resize', syncMetadata)
    element.addEventListener('timeupdate', syncTime)
    element.addEventListener('seeked', syncTime)
    element.addEventListener('play', onPlay)
    element.addEventListener('pause', onPause)
    element.addEventListener('ended', onPause)
    return () => {
      element.removeEventListener('loadedmetadata', syncMetadata)
      element.removeEventListener('durationchange', syncMetadata)
      element.removeEventListener('resize', syncMetadata)
      element.removeEventListener('timeupdate', syncTime)
      element.removeEventListener('seeked', syncTime)
      element.removeEventListener('play', onPlay)
      element.removeEventListener('pause', onPause)
      element.removeEventListener('ended', onPause)
    }
  }, [enabled, videoRef, annotating])

  const pauseAndSync = useCallback(() => {
    const element = videoRef.current
    if (!element) {
      return
    }
    element.pause()
    setCurrentTime(element.currentTime || 0)
    if (element instanceof HTMLVideoElement && element.videoWidth > 0 && element.videoHeight > 0) {
      setVideoSize({ width: element.videoWidth, height: element.videoHeight })
    }
    if (Number.isFinite(element.duration) && element.duration > 0) {
      setDuration(element.duration)
    }
  }, [videoRef])

  const seekTo = useCallback(
    (rawTime: number) => {
      const element = videoRef.current
      if (!element) {
        return
      }
      const max =
        Number.isFinite(element.duration) && element.duration > 0 ? element.duration : duration
      const clamped = Math.max(0, max > 0 ? Math.min(rawTime, max) : rawTime)
      const snapped = mobileVideoSnapTime(clamped, noteTimes)
      element.pause()
      element.currentTime = snapped
      setCurrentTime(snapped)
      onResetDraft()
    },
    [duration, noteTimes, onResetDraft, videoRef]
  )

  const togglePlay = useCallback(() => {
    const element = videoRef.current
    if (!element) {
      return
    }
    if (element.paused) {
      onResetDraft()
      void element.play().catch(() => undefined)
    } else {
      element.pause()
    }
  }, [onResetDraft, videoRef])

  const stepBy = useCallback(
    (deltaSec: number) => {
      const element = videoRef.current
      seekTo((element ? element.currentTime : currentTime) + deltaSec)
    },
    [currentTime, seekTo, videoRef]
  )

  return {
    playing,
    currentTime,
    setCurrentTime,
    duration,
    videoSize,
    pauseAndSync,
    seekTo,
    togglePlay,
    stepBy
  }
}
