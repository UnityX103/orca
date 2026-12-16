import { CLIPBOARD_IMAGE_MAX_SOURCE_BYTES } from '../../../../src/shared/clipboard/clipboard-image'
import { sliceAtCodeUnitLimit } from '../../../../src/shared/text/surrogate-safe-text-slice'
import {
  BRIDGE_MEDIA_NAME_MAX_CHARS,
  type BridgeMediaSource
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-media-verbs'
import { MOBILE_PICKED_FILE_MAX_BYTES } from './media-picker-contract'

const UNKNOWN_STAGED_MIME = 'application/octet-stream'
const DEFAULT_VIDEO_MIME = 'video/mp4'

export type PickedAsset = {
  readonly uri: string
  readonly mimeType?: string | null
  readonly width?: number
  readonly height?: number
  readonly name?: string | null
  readonly fileName?: string | null
}

export type PickerResult = {
  readonly canceled: boolean
  readonly assets?: readonly PickedAsset[] | null
}

export function maxBytesForSource(source: BridgeMediaSource): number {
  return source === 'files' || source === 'videos'
    ? MOBILE_PICKED_FILE_MAX_BYTES
    : CLIPBOARD_IMAGE_MAX_SOURCE_BYTES
}

export function fallbackMimeForSource(source: BridgeMediaSource, asset: PickedAsset): string {
  if (asset.mimeType) {
    return asset.mimeType
  }
  if (source !== 'videos') {
    return UNKNOWN_STAGED_MIME
  }
  const name = (asset.name ?? asset.fileName ?? asset.uri).toLowerCase()
  if (name.endsWith('.mov')) {
    return 'video/quicktime'
  }
  if (name.endsWith('.webm')) {
    return 'video/webm'
  }
  if (name.endsWith('.mkv')) {
    return 'video/x-matroska'
  }
  return DEFAULT_VIDEO_MIME
}

export function pickedName(asset: PickedAsset): string | null {
  const name = (asset.name ?? asset.fileName ?? '').trim()
  if (name.length === 0) {
    return null
  }
  if (name.length <= BRIDGE_MEDIA_NAME_MAX_CHARS) {
    return name
  }
  // Keep a short extension because agents infer file type from it.
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : ''
  return sliceAtCodeUnitLimit(name, BRIDGE_MEDIA_NAME_MAX_CHARS - extension.length) + extension
}

export function readAssets(result: PickerResult): readonly PickedAsset[] {
  return result.canceled ? [] : (result.assets ?? [])
}
