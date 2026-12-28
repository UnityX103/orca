import { encodeBase64Bytes } from '../../transport/encryption/base64-byte-codec'
import { BRIDGE_MEDIA_MAX_LIVE_HANDLES } from '../../mobile-web-shell/bridge/native-capabilities/bridge-media-verbs'
import {
  MOBILE_PICKED_FILE_MAX_BYTES,
  MobileFileTooLargeError,
  type MobileFileSource,
  type StagedMobileFile
} from './media-picker-contract'
import { mobilePickedFileFallbackName } from './mobile-picked-file-name'

const UNKNOWN_FILE_MIME = 'application/octet-stream'
const DEFAULT_VIDEO_MIME = 'video/mp4'
// Older iOS WebKit lacks the <input> cancel event; wait past the picker's dismiss focus before resolving empty.
const FOCUS_CANCEL_SETTLE_MS = 450

export function isIosWebView(): boolean {
  if (typeof navigator !== 'object' || typeof navigator.userAgent !== 'string') {
    return false
  }
  if (/iP(ad|hone|od)/.test(navigator.userAgent)) {
    return true
  }
  return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
}

export function isAndroidWebView(): boolean {
  if (typeof navigator !== 'object' || typeof navigator.userAgent !== 'string') {
    return false
  }
  return /\bAndroid\b/i.test(navigator.userAgent)
}

export function canUseBrowserFileInput(): boolean {
  return typeof document === 'object' && typeof document.createElement === 'function'
}

function inferBrowserFileMime(file: Pick<File, 'name' | 'type'>, source: MobileFileSource): string {
  const declared = file.type.trim()
  if (declared) {
    return declared
  }
  const lower = file.name.toLowerCase()
  if (lower.endsWith('.mov')) {
    return 'video/quicktime'
  }
  if (lower.endsWith('.mp4')) {
    return 'video/mp4'
  }
  if (lower.endsWith('.m4v')) {
    return 'video/x-m4v'
  }
  if (lower.endsWith('.webm')) {
    return 'video/webm'
  }
  if (lower.endsWith('.mkv')) {
    return 'video/x-matroska'
  }
  if (lower.endsWith('.3gp')) {
    return 'video/3gpp'
  }
  return source === 'videos' ? DEFAULT_VIDEO_MIME : UNKNOWN_FILE_MIME
}

async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer())
  }
  return await new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result))
      } else {
        reject(new Error('Failed to read picked file'))
      }
    }
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read picked file'))
    reader.readAsArrayBuffer(blob)
  })
}

export function toStagedBrowserFile(
  file: File,
  source: MobileFileSource,
  index: number
): StagedMobileFile {
  const mime = inferBrowserFileMime(file, source)
  const name = file.name.trim() || mobilePickedFileFallbackName(mime, index + 1)
  const byteLength = file.size
  if (!Number.isFinite(byteLength) || byteLength < 0 || byteLength > MOBILE_PICKED_FILE_MAX_BYTES) {
    throw new MobileFileTooLargeError(name, MOBILE_PICKED_FILE_MAX_BYTES)
  }
  return {
    name,
    mime,
    byteLength,
    read: async (offset, length) => {
      const end = Math.min(offset + length, byteLength)
      const bytes = await readBlobBytes(file.slice(offset, end))
      return { base64: encodeBase64Bytes(bytes), eof: end >= byteLength }
    },
    keepAlive: async () => {},
    release: async () => {}
  }
}

/** Opens the WebView/browser native file/media sheet synchronously so iOS WKWebView keeps user activation. */
export function pickBrowserStagedFiles(
  source: MobileFileSource = 'files'
): Promise<readonly StagedMobileFile[]> {
  if (!canUseBrowserFileInput()) {
    return Promise.resolve([])
  }
  return new Promise<readonly StagedMobileFile[]>((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    if (source === 'videos') {
      input.accept = 'video/*'
    }
    input.style.position = 'fixed'
    input.style.left = '-9999px'
    input.style.top = '0'
    input.style.opacity = '0'
    input.style.pointerEvents = 'none'

    let settled = false
    let focusTimer: ReturnType<typeof setTimeout> | null = null
    const cleanup = () => {
      if (focusTimer !== null) {
        clearTimeout(focusTimer)
        focusTimer = null
      }
      input.removeEventListener('change', onChange)
      input.removeEventListener('cancel', onCancel)
      if (typeof window === 'object') {
        window.removeEventListener('focus', onWindowFocus)
      }
      input.remove()
    }
    const finish = (files: readonly File[]) => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      try {
        const capped = files.slice(0, BRIDGE_MEDIA_MAX_LIVE_HANDLES)
        resolve(capped.map((file, index) => toStagedBrowserFile(file, source, index)))
      } catch (error) {
        reject(error)
      }
    }
    const onChange = () => finish(Array.from(input.files ?? []))
    const onCancel = () => finish([])
    const onWindowFocus = () => {
      if (focusTimer !== null) {
        clearTimeout(focusTimer)
      }
      focusTimer = setTimeout(() => finish(Array.from(input.files ?? [])), FOCUS_CANCEL_SETTLE_MS)
    }

    input.addEventListener('change', onChange, { once: true })
    input.addEventListener('cancel', onCancel, { once: true })
    if (typeof window === 'object') {
      window.addEventListener('focus', onWindowFocus)
    }
    // iOS WKWebView can drop change events on detached inputs; mount off-screen for the pick's lifetime.
    document.body?.appendChild(input)
    input.click()
  })
}
