import * as DocumentPicker from 'expo-document-picker'
import { File as FsFile } from 'expo-file-system'
import * as ImagePicker from 'expo-image-picker'
import {
  ImageLibraryPermissionError,
  MOBILE_PICKED_FILE_MAX_BYTES,
  MobileFileTooLargeError,
  type MobileFileSource,
  type PickedMobileFile,
  type StagedMobileFile
} from '../../platform/media-picking/media-picker-contract'
import { mobilePickedFileFallbackName } from '../../platform/media-picking/mobile-picked-file-name'
import { BRIDGE_MEDIA_MAX_LIVE_HANDLES } from '../../mobile-web-shell/bridge/native-capabilities/bridge-media-verbs'
import { MobileImageBase64Accumulator } from './mobile-image-base64-accumulator'
import {
  defaultMobileImageFileFactory,
  readUriAsBase64,
  type MobileImageFileFactory
} from './mobile-image-source-picker'
import { base64DecodedByteLength } from '../../../../src/shared/agent-session/agent-session-attachments'

const UNKNOWN_FILE_MIME = 'application/octet-stream'
const DEFAULT_VIDEO_MIME = 'video/mp4'

type StagedSourceFileHandle = {
  offset: number | null
  readonly size: number | null
  readBytesSync(length: number): Uint8Array
  close(): void
}

type StagedSourceFile = {
  readonly size: number
  open(): StagedSourceFileHandle
}

export type MobileStagedFileFactory = (uri: string) => StagedSourceFile

type MobileFilePickerDeps = {
  readonly launch?: typeof DocumentPicker.getDocumentAsync
  readonly requestLibraryPermission?: typeof ImagePicker.requestMediaLibraryPermissionsAsync
  readonly launchVideos?: typeof ImagePicker.launchImageLibraryAsync
  readonly createFile?: MobileImageFileFactory
  readonly createStagedFile?: MobileStagedFileFactory
}

function defaultStagedFileFactory(uri: string): StagedSourceFile {
  return new FsFile(uri)
}

function assertPickedFileSize(byteLength: number, name: string): void {
  if (!Number.isFinite(byteLength) || byteLength < 0 || byteLength > MOBILE_PICKED_FILE_MAX_BYTES) {
    throw new MobileFileTooLargeError(name)
  }
}

function inferVideoMime(asset: {
  mimeType?: string | null
  fileName?: string | null
  uri: string
}): string {
  if (asset.mimeType) {
    return asset.mimeType
  }
  const lower = (asset.fileName ?? asset.uri).toLowerCase()
  if (lower.endsWith('.mov')) {
    return 'video/quicktime'
  }
  if (lower.endsWith('.webm')) {
    return 'video/webm'
  }
  if (lower.endsWith('.mkv')) {
    return 'video/x-matroska'
  }
  return DEFAULT_VIDEO_MIME
}

function createStagedFileEntry(
  uri: string,
  name: string,
  mime: string,
  declaredSize: number | undefined | null,
  createFile: MobileStagedFileFactory
): StagedMobileFile {
  if (typeof declaredSize === 'number' && Number.isFinite(declaredSize)) {
    assertPickedFileSize(declaredSize, name)
  }
  const file = createFile(uri)
  const byteLength = file.size
  assertPickedFileSize(byteLength, name)
  return {
    name,
    mime,
    byteLength,
    read: async (offset, length) => {
      const handle = file.open()
      try {
        const end = Math.min(offset + length, byteLength)
        handle.offset = offset
        const accumulator = new MobileImageBase64Accumulator()
        let read = offset
        while (read < end) {
          const bytes = handle.readBytesSync(end - read)
          if (bytes.byteLength === 0) {
            break
          }
          read += bytes.byteLength
          accumulator.append(bytes)
        }
        return { base64: accumulator.finish(), eof: read >= byteLength }
      } finally {
        handle.close()
      }
    },
    keepAlive: async () => {},
    release: async () => {}
  }
}

// An oversized file stops the pick; files already yielded remain with the caller.
export async function* pickMobileFiles(
  deps?: MobileFilePickerDeps
): AsyncGenerator<PickedMobileFile> {
  const launch = deps?.launch ?? DocumentPicker.getDocumentAsync
  const createFile = deps?.createFile ?? defaultMobileImageFileFactory
  const result = await launch({ type: '*/*', multiple: true, copyToCacheDirectory: true })
  if (result.canceled) {
    return
  }
  for (const asset of result.assets) {
    if (!asset.uri) {
      continue
    }
    const name = asset.name.trim() || 'attachment'
    const base64 = await readUriAsBase64(
      asset.uri,
      asset.size,
      createFile,
      (byteLength) => assertPickedFileSize(byteLength, name),
      MOBILE_PICKED_FILE_MAX_BYTES
    )
    yield {
      name,
      mime: asset.mimeType ?? UNKNOWN_FILE_MIME,
      byteLength: base64DecodedByteLength(base64),
      base64
    }
  }
}

/** Pick files or library videos for chunked reading so 200 MB items never buffer whole in memory. */
export async function pickStagedMobileFiles(
  source: MobileFileSource = 'files',
  deps?: MobileFilePickerDeps
): Promise<readonly StagedMobileFile[]> {
  const createFile = deps?.createStagedFile ?? defaultStagedFileFactory
  if (source === 'videos') {
    const requestPermission =
      deps?.requestLibraryPermission ?? ImagePicker.requestMediaLibraryPermissionsAsync
    const permission = await requestPermission()
    if (!permission.granted) {
      throw new ImageLibraryPermissionError()
    }
    const launchVideos = deps?.launchVideos ?? ImagePicker.launchImageLibraryAsync
    const result = await launchVideos({
      mediaTypes: ['videos'],
      base64: false,
      allowsMultipleSelection: true,
      selectionLimit: BRIDGE_MEDIA_MAX_LIVE_HANDLES,
      orderedSelection: true,
      videoExportPreset: ImagePicker.VideoExportPreset.Passthrough
    })
    if (result.canceled) {
      return []
    }
    const files: StagedMobileFile[] = []
    for (const [index, asset] of result.assets.entries()) {
      if (!asset.uri) {
        continue
      }
      const mime = inferVideoMime(asset)
      const name = asset.fileName?.trim() || mobilePickedFileFallbackName(mime, index + 1)
      files.push(createStagedFileEntry(asset.uri, name, mime, asset.fileSize, createFile))
    }
    return files
  }

  const launch = deps?.launch ?? DocumentPicker.getDocumentAsync
  const result = await launch({ type: '*/*', multiple: true, copyToCacheDirectory: true })
  if (result.canceled) {
    return []
  }
  const files: StagedMobileFile[] = []
  for (const [index, asset] of result.assets.entries()) {
    if (!asset.uri) {
      continue
    }
    const mime = asset.mimeType ?? UNKNOWN_FILE_MIME
    const name = asset.name.trim() || mobilePickedFileFallbackName(mime, index + 1)
    files.push(createStagedFileEntry(asset.uri, name, mime, asset.size, createFile))
  }
  return files
}
