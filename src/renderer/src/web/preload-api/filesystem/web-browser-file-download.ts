import type {
  RuntimeFilePreviewResult,
  RuntimeFileReadChunkResult
} from '../../../../../shared/file-content/runtime-file-read'

const BROWSER_DOWNLOAD_REVOKE_DELAY_MS = 60_000
const BROWSER_DOWNLOAD_CHUNK_BYTES = 384 * 1024

export type BrowserDownloadTrigger = (blob: Blob, fileName: string) => void

type PendingBrowserDownload = {
  suggestedName: string
  chunks: Uint8Array<ArrayBuffer>[]
}

export function sanitizeBrowserDownloadName(suggestedName: string): string {
  const trimmed = suggestedName.trim()
  const lastSeparator = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  const base = (lastSeparator === -1 ? trimmed : trimmed.slice(lastSeparator + 1))
    .replace(/[\r\n\0]+/g, '')
    .trim()
  return base || 'download'
}

export function decodeBrowserDownloadBase64(contentBase64: string): Uint8Array<ArrayBuffer> {
  if (!contentBase64) {
    return new Uint8Array(new ArrayBuffer(0))
  }
  const binary = atob(contentBase64)
  const buffer = new ArrayBuffer(binary.length)
  const bytes = new Uint8Array(buffer)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

export function encodeBrowserDownloadUtf8(content: string): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(content)
  const buffer = new ArrayBuffer(encoded.byteLength)
  const bytes = new Uint8Array(buffer)
  bytes.set(encoded)
  return bytes
}

export function triggerBrowserBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.rel = 'noopener'
  anchor.style.display = 'none'
  document.body?.append(anchor)
  try {
    anchor.click()
  } finally {
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), BROWSER_DOWNLOAD_REVOKE_DELAY_MS)
  }
}

/** Browser-backed implementation of desktop fs download primitives for paired web clients. */
export function createWebBrowserFileDownloadApi(
  triggerDownload: BrowserDownloadTrigger = triggerBrowserBlobDownload
) {
  const transfers = new Map<string, PendingBrowserDownload>()
  let nextTransferNumber = 1

  const saveDownloadedFile = async ({
    suggestedName,
    content,
    encoding
  }: {
    suggestedName: string
    content: string
    encoding: 'utf8' | 'base64'
  }): Promise<{ canceled: false; destinationPath: string }> => {
    const fileName = sanitizeBrowserDownloadName(suggestedName)
    const bytes =
      encoding === 'base64'
        ? decodeBrowserDownloadBase64(content)
        : encodeBrowserDownloadUtf8(content)
    triggerDownload(new Blob([bytes], { type: 'application/octet-stream' }), fileName)
    return { canceled: false, destinationPath: fileName }
  }

  const startDownloadedFile = async ({
    suggestedName
  }: {
    suggestedName: string
  }): Promise<{ canceled: false; transferId: string; destinationPath: string }> => {
    const fileName = sanitizeBrowserDownloadName(suggestedName)
    const transferId = `web-download-${nextTransferNumber++}`
    transfers.set(transferId, { suggestedName: fileName, chunks: [] })
    return { canceled: false, transferId, destinationPath: fileName }
  }

  const appendDownloadedFileChunk = async ({
    transferId,
    contentBase64
  }: {
    transferId: string
    contentBase64: string
  }): Promise<{ ok: true }> => {
    const transfer = transfers.get(transferId)
    if (!transfer) {
      throw new Error('Download transfer is no longer active.')
    }
    if (contentBase64) {
      transfer.chunks.push(decodeBrowserDownloadBase64(contentBase64))
    }
    return { ok: true }
  }

  const finishDownloadedFile = async ({
    transferId
  }: {
    transferId: string
  }): Promise<{ canceled: false; destinationPath: string }> => {
    const transfer = transfers.get(transferId)
    if (!transfer) {
      throw new Error('Download transfer is no longer active.')
    }
    transfers.delete(transferId)
    triggerDownload(
      new Blob(transfer.chunks, { type: 'application/octet-stream' }),
      transfer.suggestedName
    )
    return { canceled: false, destinationPath: transfer.suggestedName }
  }

  const cancelDownloadedFile = async ({
    transferId
  }: {
    transferId: string
  }): Promise<{ ok: true }> => {
    transfers.delete(transferId)
    return { ok: true }
  }

  return {
    saveDownloadedFile,
    startDownloadedFile,
    appendDownloadedFileChunk,
    finishDownloadedFile,
    cancelDownloadedFile
  }
}

export async function downloadRuntimeFileInBrowser(args: {
  browserDownloads: ReturnType<typeof createWebBrowserFileDownloadApi>
  suggestedName: string
  readChunk: (offset: number, length: number) => Promise<RuntimeFileReadChunkResult>
  readPreview: () => Promise<RuntimeFilePreviewResult>
}): Promise<{ canceled: false; destinationPath: string }> {
  const { browserDownloads, suggestedName, readChunk, readPreview } = args
  const transfer = await browserDownloads.startDownloadedFile({ suggestedName })
  let finished = false
  try {
    let offset = 0
    for (;;) {
      const chunk = await readChunk(offset, BROWSER_DOWNLOAD_CHUNK_BYTES)
      if (chunk.bytesRead > 0) {
        await browserDownloads.appendDownloadedFileChunk({
          transferId: transfer.transferId,
          contentBase64: chunk.contentBase64
        })
      }
      offset += chunk.bytesRead
      if (chunk.eof) {
        break
      }
      if (chunk.bytesRead <= 0) {
        throw new Error('Remote download stalled before reaching EOF')
      }
    }
    const result = await browserDownloads.finishDownloadedFile({ transferId: transfer.transferId })
    finished = true
    return result
  } catch (error) {
    if (!finished) {
      await browserDownloads
        .cancelDownloadedFile({ transferId: transfer.transferId })
        .catch(() => {})
    }
    if (error instanceof Error && error.message.includes('method_not_found')) {
      const preview = await readPreview()
      return browserDownloads.saveDownloadedFile({
        suggestedName,
        content: preview.content,
        encoding: preview.isBinary ? 'base64' : 'utf8'
      })
    }
    throw error
  }
}
