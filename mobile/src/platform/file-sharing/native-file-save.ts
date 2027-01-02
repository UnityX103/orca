import {
  saveFileToDownloads,
  saveImageToPhotos,
  saveVideoToPhotos,
  shareFile
} from '../../../modules/orca-mobile-web-shell/src/index'
import { getRuntimePathBasename } from '../../../../src/shared/file-access/cross-platform-path'
import { isKnownRasterImageMimeType } from '../../../../src/shared/file-preview/raster-image-preview-limits'
import { mobileFileMediaMime } from '../../files/media/mobile-file-media'
import {
  fileSaveParamsSchema,
  type BridgeFileSaveDestination
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  createNativeHostFileHandoff,
  hostFileRequestPath
} from '../host-file-handoff/native-host-file-handoff'

const UNKNOWN_FILE_MIME = 'application/octet-stream'

// Serves native.file.save: saves videos/images directly to Photos/Gallery, other files to Android
// Downloads/Orca, and falls back to the system share sheet (Save to Files on iOS).
export function createNativeFileSaver(
  readClient: () => RpcClient | null,
  isFocused: () => boolean
) {
  const handoff = createNativeHostFileHandoff<BridgeFileSaveDestination>({
    folder: 'orca-file-save',
    noun: 'file',
    outdatedHostCode: 'native_file_host_outdated',
    allowEmpty: true,
    readClient,
    isFocused,
    present: async (uri, file, request): Promise<BridgeFileSaveDestination> => {
      const path = hostFileRequestPath(request)
      const basename = getRuntimePathBasename(path) || 'file'
      const mime = mobileFileMediaMime(path) ?? (file.type || UNKNOWN_FILE_MIME)
      if (mime.startsWith('video/')) {
        if (await saveVideoToPhotos(uri, mime, basename)) {
          return 'photos'
        }
      } else if (isKnownRasterImageMimeType(mime)) {
        await saveImageToPhotos(uri, mime)
        return 'photos'
      } else if (await saveFileToDownloads(uri, mime, basename)) {
        return 'downloads'
      }
      await shareFile(uri, mime)
      return 'sheet'
    }
  })
  return {
    serve: async (params: unknown): Promise<{ destination: BridgeFileSaveDestination }> => {
      const request = fileSaveParamsSchema.parse(params)
      if (request.action === 'open') {
        const destination = await handoff.open(request)
        return { destination }
      }
      handoff.cancel()
      return { destination: 'sheet' }
    },
    dispose: handoff.cancel
  }
}
