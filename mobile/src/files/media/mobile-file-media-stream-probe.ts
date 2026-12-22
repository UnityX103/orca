import type { RpcFailure } from '../../transport/rpc/rpc-wire-types'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import type { MobileTerminalArtifactPreviewSource } from '../terminal-artifacts/mobile-terminal-artifact-grant-refresh'
import { MobileMediaHostOutdatedError } from './mobile-file-media-download'
import {
  openMobileFileMediaRangeSource,
  type MobileMediaRangeSource
} from './mobile-file-media-range-source'
import {
  prepareProgressiveMp4Stream,
  type MobileProgressiveMediaStream
} from './mobile-progressive-media-source'

export type ProgressiveMp4ProbeResult = {
  rangeSource: MobileMediaRangeSource
  chunk0?: Uint8Array
  stream: MobileProgressiveMediaStream | null
}

export async function probeProgressiveMp4Source(args: {
  client: MobileFilePreviewRpcSender
  target: Parameters<typeof openMobileFileMediaRangeSource>[1]
  signal: AbortSignal
  onProgress: (bytes: number, total: number) => void
  refreshArtifact: (
    source: MobileTerminalArtifactPreviewSource,
    refusal: RpcFailure['error'],
    signal?: AbortSignal
  ) => Promise<MobileTerminalArtifactPreviewSource | null>
}): Promise<ProgressiveMp4ProbeResult> {
  const { client, target, signal, onProgress, refreshArtifact } = args
  const rangeSource = await openMobileFileMediaRangeSource(client, target, signal, refreshArtifact)
  if (!signal.aborted) {
    onProgress(0, rangeSource.size)
  }
  let chunk0: Uint8Array | undefined
  let stream: MobileProgressiveMediaStream | null = null
  if (rangeSource.size > rangeSource.chunkSize * 2) {
    try {
      chunk0 = await rangeSource.readChunk(0, rangeSource.chunkSize, signal)
      if (!signal.aborted) {
        onProgress(chunk0.byteLength, rangeSource.size)
      }
      stream = await prepareProgressiveMp4Stream({
        fileSize: rangeSource.size,
        chunkSize: rangeSource.chunkSize,
        initialChunk0: chunk0,
        readChunk: rangeSource.readChunk,
        signal
      })
    } catch (probeError: unknown) {
      const msg = probeError instanceof Error ? probeError.message : ''
      if (
        signal.aborted ||
        probeError instanceof MobileMediaHostOutdatedError ||
        msg.includes('changed')
      ) {
        throw probeError
      }
      // Transient probe failure: fall through to downloadAll reusing stat (and chunk 0 if read).
      stream = null
    }
  }
  return { rangeSource, chunk0, stream }
}
