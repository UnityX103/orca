import { describe, expect, it } from 'vitest'
import {
  createWebBrowserFileDownloadApi,
  downloadRuntimeFileInBrowser,
  sanitizeBrowserDownloadName
} from './web-browser-file-download'

describe('web browser file download', () => {
  it('sanitizes POSIX and Windows paths into safe filenames', () => {
    expect(sanitizeBrowserDownloadName('/Users/dev/reports/summary.pdf')).toBe('summary.pdf')
    expect(sanitizeBrowserDownloadName('C:\\Users\\dev\\archive (1).zip')).toBe('archive (1).zip')
    expect(sanitizeBrowserDownloadName('  notes\r\n.txt  ')).toBe('notes.txt')
    expect(sanitizeBrowserDownloadName('   /  ')).toBe('download')
  })

  it('saves utf8 and base64 downloads as blobs with exact bytes', async () => {
    const triggered: { fileName: string; bytes: Uint8Array }[] = []
    const api = createWebBrowserFileDownloadApi((blob, fileName) => {
      void blob.arrayBuffer().then((buf) => {
        triggered.push({ fileName, bytes: new Uint8Array(buf) })
      })
    })

    const utf8Result = await api.saveDownloadedFile({
      suggestedName: 'dir/hello.txt',
      content: '你好 Orca',
      encoding: 'utf8'
    })
    expect(utf8Result).toEqual({ canceled: false, destinationPath: 'hello.txt' })

    const base64Result = await api.saveDownloadedFile({
      suggestedName: 'bin.dat',
      content: btoa(String.fromCharCode(0, 1, 2, 254, 255)),
      encoding: 'base64'
    })
    expect(base64Result).toEqual({ canceled: false, destinationPath: 'bin.dat' })

    await Promise.resolve()
    await Promise.resolve()
    expect(triggered).toHaveLength(2)
    expect(triggered[0].fileName).toBe('hello.txt')
    expect(new TextDecoder().decode(triggered[0].bytes)).toBe('你好 Orca')
    expect(triggered[1].fileName).toBe('bin.dat')
    expect(Array.from(triggered[1].bytes)).toEqual([0, 1, 2, 254, 255])
  })

  it('assembles chunked transfers in order and rejects writes after finish or cancel', async () => {
    const downloads: { fileName: string; blob: Blob }[] = []
    const api = createWebBrowserFileDownloadApi((blob, fileName) => {
      downloads.push({ fileName, blob })
    })

    const started = await api.startDownloadedFile({ suggestedName: 'nested/report.bin' })
    await api.appendDownloadedFileChunk({
      transferId: started.transferId,
      contentBase64: btoa('hello ')
    })
    await api.appendDownloadedFileChunk({
      transferId: started.transferId,
      contentBase64: btoa('world')
    })
    const finished = await api.finishDownloadedFile({ transferId: started.transferId })
    expect(finished).toEqual({ canceled: false, destinationPath: 'report.bin' })
    expect(downloads).toHaveLength(1)
    expect(downloads[0].fileName).toBe('report.bin')
    expect(await downloads[0].blob.text()).toBe('hello world')

    await expect(
      api.appendDownloadedFileChunk({
        transferId: started.transferId,
        contentBase64: btoa('late')
      })
    ).rejects.toThrow()

    const canceled = await api.startDownloadedFile({ suggestedName: 'aborted.bin' })
    await api.cancelDownloadedFile({ transferId: canceled.transferId })
    await expect(api.finishDownloadedFile({ transferId: canceled.transferId })).rejects.toThrow()
  })

  it('falls back to readPreview when files.readChunk reports method_not_found', async () => {
    const downloads: { fileName: string; blob: Blob }[] = []
    const browserDownloads = createWebBrowserFileDownloadApi((blob, fileName) => {
      downloads.push({ fileName, blob })
    })

    const result = await downloadRuntimeFileInBrowser({
      browserDownloads,
      suggestedName: 'legacy.txt',
      readChunk: async () => {
        throw new Error('method_not_found')
      },
      readPreview: async () => ({
        content: 'legacy preview body',
        isBinary: false,
        isImage: false,
        size: 19
      })
    })
    expect(result).toEqual({ canceled: false, destinationPath: 'legacy.txt' })
    expect(downloads).toHaveLength(1)
    expect(await downloads[0].blob.text()).toBe('legacy preview body')
  })
})
