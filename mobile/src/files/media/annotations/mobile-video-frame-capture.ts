import { GENERATED_NOTE_IMAGE_MAX_BYTES } from '../../../../../src/shared/native-chat/media-notes/generated-note-image'
import { drawNativeChatNoteMarks } from '../../../../../src/shared/native-chat/media-notes/media-notes-draw-marks'
import {
  groupNativeChatNotesByFrame,
  nativeChatNoteImageSize,
  nativeChatNoteTimeDigits,
  nativeChatNotesImageName,
  nativeChatNotesText,
  nativeChatPathFileName,
  nativeChatSameNoteFrame,
  nativeChatUniqueNotesImageName,
  type NativeChatMediaNote
} from '../../../../../src/shared/native-chat/media-notes/media-notes-model'
import { saveMobileClipboardImageAsTempFile } from '../../attachments/mobile-clipboard-image'
import type { MobileClipboardImageRpcSender } from '../../attachments/mobile-clipboard-image-operations'
import {
  createMobilePromptStashEntry,
  type MobilePromptStashRpcSender
} from '../../../session/native-chat/stash/mobile-prompt-stash-operations'
import { mobileVideoNoteTime } from './mobile-video-notes-state'

export type CapturedMobileVideoFrame = {
  readonly time: number
  readonly blob: Blob
  readonly width: number
  readonly height: number
}

export class MobileVideoBlankFrameError extends Error {
  constructor() {
    super('Captured video frame appears blank on this playback stream.')
    this.name = 'MobileVideoBlankFrameError'
  }
}

const READY_TIMEOUT_MS = 5000
const FIT_STEPS = 4
const FIT_SCALE = 0.75

function waitForDecodedFrame(video: HTMLVideoElement): Promise<boolean> {
  if (video.readyState >= 2 && !video.seeking) {
    return Promise.resolve(true)
  }
  return new Promise<boolean>((resolve) => {
    const events = ['loadeddata', 'canplay', 'seeked'] as const
    const finish = (ok: boolean): void => {
      clearTimeout(timer)
      for (const name of events) {
        video.removeEventListener(name, check)
      }
      video.removeEventListener('error', fail)
      video.removeEventListener('emptied', fail)
      resolve(ok)
    }
    const check = (): void => {
      if (video.readyState >= 2 && !video.seeking) {
        finish(true)
      }
    }
    const fail = (): void => finish(false)
    const timer = setTimeout(fail, READY_TIMEOUT_MS)
    for (const name of events) {
      video.addEventListener(name, check)
    }
    video.addEventListener('error', fail)
    video.addEventListener('emptied', fail)
  })
}

function waitTwoAnimationFrames(): Promise<void> {
  if (typeof requestAnimationFrame !== 'function') {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve())
    })
  })
}

function isCanvasBlank(canvas: HTMLCanvasElement): boolean {
  const probe = document.createElement('canvas')
  probe.width = 16
  probe.height = 16
  try {
    const ctx = probe.getContext('2d')
    if (!ctx) {
      return false
    }
    ctx.drawImage(canvas, 0, 0, 16, 16)
    const data = ctx.getImageData(0, 0, 16, 16).data
    for (let i = 3; i < data.length; i += 4) {
      if (data[i]! > 0) {
        return false
      }
    }
    return true
  } catch {
    return false
  } finally {
    probe.width = 0
    probe.height = 0
  }
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Could not encode video frame PNG.'))),
      'image/png'
    )
  })
}

export async function captureCleanMobileVideoFrame(
  video: HTMLVideoElement
): Promise<CapturedMobileVideoFrame> {
  video.pause()
  const ready = await waitForDecodedFrame(video)
  if (!ready || video.videoWidth <= 0 || video.videoHeight <= 0) {
    throw new Error('Video frame is not ready to capture.')
  }
  await waitTwoAnimationFrames()
  const { width, height } = nativeChatNoteImageSize(video.videoWidth, video.videoHeight)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  try {
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      throw new Error('Canvas 2D context is unavailable.')
    }
    ctx.drawImage(video, 0, 0, width, height)
    if (isCanvasBlank(canvas)) {
      throw new MobileVideoBlankFrameError()
    }
    const blob = await canvasToPngBlob(canvas)
    return {
      time: mobileVideoNoteTime(video.currentTime),
      blob,
      width,
      height
    }
  } finally {
    // Release backing store immediately for iOS WKWebView canvas memory limits.
    canvas.width = 0
    canvas.height = 0
  }
}

function loadBlobImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob)
    const img = new window.Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('Could not decode captured video frame.'))
    }
    img.src = url
  })
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const comma = result.indexOf(',')
      if (comma === -1) {
        reject(new Error('Could not encode image to base64.'))
        return
      }
      resolve(result.slice(comma + 1))
    }
    reader.onerror = () => reject(new Error('Could not read encoded frame blob.'))
    reader.readAsDataURL(blob)
  })
}

export async function renderMarkedMobileVideoFrameBase64(
  snapshot: CapturedMobileVideoFrame,
  groupNotes: readonly NativeChatMediaNote[]
): Promise<string> {
  const image = await loadBlobImage(snapshot.blob)
  let { width, height } = nativeChatNoteImageSize(snapshot.width, snapshot.height)
  for (let step = 0; ; step += 1) {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    try {
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        throw new Error('Canvas 2D context is unavailable.')
      }
      ctx.drawImage(image, 0, 0, width, height)
      drawNativeChatNoteMarks(ctx, width, height, groupNotes)
      const blob = await canvasToPngBlob(canvas)
      if (blob.size <= GENERATED_NOTE_IMAGE_MAX_BYTES) {
        return await blobToBase64(blob)
      }
      if (step >= FIT_STEPS) {
        throw new Error('The marked video frame is too large to save.')
      }
      width = Math.max(1, Math.round(width * FIT_SCALE))
      height = Math.max(1, Math.round(height * FIT_SCALE))
    } finally {
      canvas.width = 0
      canvas.height = 0
    }
  }
}

export async function saveMobileVideoNotesToWorkspaceStash(args: {
  client: MobileClipboardImageRpcSender & MobilePromptStashRpcSender
  worktreeId: string
  mediaPath: string
  mediaName: string
  notes: readonly NativeChatMediaNote[]
  snapshots: readonly CapturedMobileVideoFrame[]
  video?: HTMLVideoElement | null
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: 'full' }> {
  const groups = groupNativeChatNotesByFrame(args.notes)
  const digits = nativeChatNoteTimeDigits(args.notes)
  const takenNames = new Set<string>()
  const uploadedImages: { path: string }[] = []
  const storedNames: (string | undefined)[] = []

  for (const group of groups) {
    const time = group[0]?.time
    const fileName = nativeChatUniqueNotesImageName(
      nativeChatNotesImageName(args.mediaPath, time, digits),
      takenNames
    )
    takenNames.add(fileName)
    let snapshot =
      time === undefined
        ? undefined
        : args.snapshots.find((candidate) => nativeChatSameNoteFrame(candidate.time, time))
    if (!snapshot && args.video && time !== undefined) {
      if (Math.abs(args.video.currentTime - time) > 0.01) {
        args.video.currentTime = time
      }
      snapshot = await captureCleanMobileVideoFrame(args.video)
    }
    if (snapshot) {
      const base64 = await renderMarkedMobileVideoFrameBase64(snapshot, group)
      const storedPath = await saveMobileClipboardImageAsTempFile(args.client, base64, {
        fileName,
        storage: 'prompt-stash'
      })
      uploadedImages.push({ path: storedPath })
      storedNames.push(nativeChatPathFileName(storedPath))
    } else {
      storedNames.push(undefined)
    }
  }

  const hasAnyFrameImage = uploadedImages.length > 0
  const text = nativeChatNotesText(
    args.mediaPath,
    args.notes,
    hasAnyFrameImage ? storedNames : null
  )
  const result = await createMobilePromptStashEntry(args.client, {
    worktreeId: args.worktreeId,
    text,
    images: uploadedImages,
    source: {
      kind: 'video-notes',
      mediaPath: args.mediaPath,
      mediaName: args.mediaName,
      noteCount: args.notes.length
    }
  })
  return result.ok ? { ok: true } : { ok: false, reason: result.reason }
}
