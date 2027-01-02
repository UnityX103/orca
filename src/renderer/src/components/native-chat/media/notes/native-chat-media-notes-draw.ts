import { nativeChatNoteImageSize, type NativeChatMediaNote } from './native-chat-media-notes'
import { GENERATED_NOTE_IMAGE_MAX_BYTES } from '#shared/native-chat/media-notes/generated-note-image'
import {
  drawNativeChatNoteMarks,
  nativeChatNoteBadgePoint
} from '#shared/native-chat/media-notes/media-notes-draw-marks'

export { nativeChatNoteBadgePoint }

/** Smaller steps tried when a marked image encodes over the byte budget. */
const FIT_STEPS = 4
const FIT_SCALE = 0.75

export async function drawNativeChatNotesImage(
  source: ImageBitmapSource,
  sourceSize: { width: number; height: number },
  notes: readonly NativeChatMediaNote[]
): Promise<Blob> {
  let { width, height } = nativeChatNoteImageSize(sourceSize.width, sourceSize.height)
  for (let step = 0; ; step += 1) {
    const blob = await drawNotesImageAt(source, width, height, notes)
    if (blob.size <= GENERATED_NOTE_IMAGE_MAX_BYTES) {
      return blob
    }
    if (step >= FIT_STEPS) {
      throw new Error('The marked image is too large to send.')
    }
    width = Math.max(1, Math.round(width * FIT_SCALE))
    height = Math.max(1, Math.round(height * FIT_SCALE))
  }
}

async function drawNotesImageAt(
  source: ImageBitmapSource,
  width: number,
  height: number,
  notes: readonly NativeChatMediaNote[]
): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  try {
    const context = canvas.getContext('2d')
    if (!context) {
      throw new Error('Canvas drawing is unavailable.')
    }
    const bitmap = await createImageBitmap(source, {
      resizeWidth: width,
      resizeHeight: height,
      resizeQuality: 'high'
    })
    try {
      context.drawImage(bitmap, 0, 0)
    } finally {
      bitmap.close()
    }
    drawNativeChatNoteMarks(context, width, height, notes)
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) =>
          blob ? resolve(blob) : reject(new Error('The marked image could not be encoded.')),
        'image/png'
      )
    )
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}
