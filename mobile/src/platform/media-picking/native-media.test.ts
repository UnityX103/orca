import { describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_IMAGE_MAX_SOURCE_BYTES } from '../../../../src/shared/clipboard/clipboard-image'
import { MOBILE_PICKED_FILE_MAX_BYTES } from './media-picker-contract'
import {
  mediaNameResultSchema,
  mediaPickResultSchema,
  mediaReadParamsSchema,
  mediaSkippedResultSchema
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-media-verbs'
import { BridgeNativeVerbRefusedError } from '../../mobile-web-shell/host-bridge/bridge-host-errors'
import { MediaHandleRegistry } from '../../mobile-web-shell/native-capabilities/media-handle-registry'

vi.mock('expo-file-system', () => ({ FileMode: { ReadOnly: 'r' } }))

import { createNativeMediaVerbServer } from './native-media'

function fakeFile(size: number) {
  return {
    size,
    open: () => ({
      offset: 0,
      readBytes: async () => new Uint8Array(0),
      close: () => {}
    })
  }
}

describe('createNativeMediaVerbServer', () => {
  it('stages valid items in a mixed multi-select, discards only owned failures, and keeps provider URIs untouched', async () => {
    const discarded: string[] = []
    const registry = new MediaHandleRegistry({
      now: () => 1_000,
      discard: (uri) => discarded.push(uri)
    })
    const server = createNativeMediaVerbServer({
      registry,
      launchLibrary: async () => ({
        canceled: false,
        assets: [
          { uri: 'file:///good-1.jpg', mimeType: 'image/jpeg' },
          { uri: 'file:///too-large.jpg', mimeType: 'image/jpeg' },
          { uri: 'content://provider/unreadable.jpg', mimeType: 'image/jpeg' },
          { uri: 'file:///good-2.jpg', mimeType: 'image/jpeg' }
        ]
      }),
      launchVideos: async () => ({ canceled: true, assets: [] }),
      launchFiles: async () => ({ canceled: true, assets: [] }),
      readClipboardImage: async () => null,
      stageBase64: () => 'file:///clip.png',
      openFile: (uri) => {
        if (uri === 'file:///too-large.jpg') {
          return fakeFile(CLIPBOARD_IMAGE_MAX_SOURCE_BYTES + 1)
        }
        if (uri === 'content://provider/unreadable.jpg') {
          return fakeFile(0)
        }
        return fakeFile(uri === 'file:///good-1.jpg' ? 512 : 1024)
      },
      ownsStagedUri: (uri) => uri.startsWith('file:'),
      copyIntoCache: (uri) => uri,
      discard: (uri) => discarded.push(uri),
      reportsSkipped: () => true
    })

    const result = mediaPickResultSchema.parse(
      await server('native.media.pick', {
        source: 'library',
        multiple: true
      })
    )

    expect(result.items.map((item) => item.byteLength)).toEqual([512, 1024])
    expect(discarded).toEqual(['file:///too-large.jpg'])
    expect(mediaSkippedResultSchema.parse(await server('native.media.skipped', {}))).toEqual({
      count: 2,
      reason: 'native_media_too_large'
    })
    expect(mediaSkippedResultSchema.parse(await server('native.media.skipped', {}))).toEqual({
      count: 0,
      reason: null
    })
  })

  it('still rejects with native_media_too_large when every picked item exceeds the staging ceiling', async () => {
    const discarded: string[] = []
    const registry = new MediaHandleRegistry({
      now: () => 1_000,
      discard: (uri) => discarded.push(uri)
    })
    const server = createNativeMediaVerbServer({
      registry,
      launchLibrary: async () => ({
        canceled: false,
        assets: [
          { uri: 'file:///huge-1.jpg', mimeType: 'image/jpeg' },
          { uri: 'file:///huge-2.jpg', mimeType: 'image/jpeg' }
        ]
      }),
      launchVideos: async () => ({ canceled: true, assets: [] }),
      launchFiles: async () => ({ canceled: true, assets: [] }),
      readClipboardImage: async () => null,
      stageBase64: () => 'file:///clip.png',
      openFile: () => fakeFile(CLIPBOARD_IMAGE_MAX_SOURCE_BYTES + 1),
      ownsStagedUri: (uri) => uri.startsWith('file:'),
      copyIntoCache: (uri) => uri,
      discard: (uri) => discarded.push(uri),
      reportsSkipped: () => true
    })

    let thrown: unknown = null
    try {
      await server('native.media.pick', { source: 'library', multiple: true })
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(BridgeNativeVerbRefusedError)
    if (thrown instanceof BridgeNativeVerbRefusedError) {
      expect(thrown.code).toBe('native_media_too_large')
    }
    expect(discarded).toEqual(['file:///huge-1.jpg', 'file:///huge-2.jpg'])
    expect(mediaSkippedResultSchema.parse(await server('native.media.skipped', {}))).toEqual({
      count: 0,
      reason: null
    })
  })

  it('rejects a mixed multi-select atomically and discards owned files when the page lacks native.media.skipped', async () => {
    const discarded: string[] = []
    const registry = new MediaHandleRegistry({
      now: () => 1_000,
      discard: (uri) => discarded.push(uri)
    })
    const server = createNativeMediaVerbServer({
      registry,
      launchLibrary: async () => ({
        canceled: false,
        assets: [
          { uri: 'file:///good-1.jpg', mimeType: 'image/jpeg' },
          { uri: 'file:///too-large.jpg', mimeType: 'image/jpeg' },
          { uri: 'file:///good-2.jpg', mimeType: 'image/jpeg' }
        ]
      }),
      launchVideos: async () => ({ canceled: true, assets: [] }),
      launchFiles: async () => ({ canceled: true, assets: [] }),
      readClipboardImage: async () => null,
      stageBase64: () => 'file:///clip.png',
      openFile: (uri) =>
        fakeFile(uri === 'file:///too-large.jpg' ? CLIPBOARD_IMAGE_MAX_SOURCE_BYTES + 1 : 512),
      ownsStagedUri: (uri) => uri.startsWith('file:'),
      copyIntoCache: (uri) => uri,
      discard: (uri) => discarded.push(uri),
      reportsSkipped: () => false
    })

    let thrown: unknown = null
    try {
      await server('native.media.pick', { source: 'library', multiple: true })
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(BridgeNativeVerbRefusedError)
    if (thrown instanceof BridgeNativeVerbRefusedError) {
      expect(thrown.code).toBe('native_media_too_large')
    }
    expect(discarded).toEqual(['file:///too-large.jpg', 'file:///good-1.jpg', 'file:///good-2.jpg'])
  })

  it('caps a long picked name without splitting an emoji, keeping its extension', async () => {
    const registry = new MediaHandleRegistry({ now: () => 1_000, discard: () => {} })
    const server = createNativeMediaVerbServer({
      registry,
      launchLibrary: async () => ({
        canceled: false,
        assets: [
          {
            uri: 'file:///long.jpg',
            mimeType: 'image/jpeg',
            fileName: `${'n'.repeat(250)}\u{1F600}${'m'.repeat(10)}.jpg`
          }
        ]
      }),
      launchVideos: async () => ({ canceled: true, assets: [] }),
      launchFiles: async () => ({ canceled: true, assets: [] }),
      readClipboardImage: async () => null,
      stageBase64: () => 'file:///clip.png',
      openFile: () => fakeFile(512),
      ownsStagedUri: (uri) => uri.startsWith('file:'),
      copyIntoCache: (uri) => uri,
      discard: () => {},
      reportsSkipped: () => true
    })

    const [item] = mediaPickResultSchema.parse(
      await server('native.media.pick', { source: 'library', multiple: false })
    ).items
    expect(item).toBeDefined()
    const { name } = mediaNameResultSchema.parse(
      await server('native.media.name', { handle: item?.handle })
    )
    expect(name).toBe(`${'n'.repeat(250)}.jpg`)
  })

  it('stages 200 MB videos and files while refusing anything over the 200 MB limit', async () => {
    const discarded: string[] = []
    const registry = new MediaHandleRegistry({
      now: () => 1_000,
      discard: (uri) => discarded.push(uri)
    })
    const server = createNativeMediaVerbServer({
      registry,
      launchLibrary: async () => ({ canceled: true, assets: [] }),
      launchVideos: async () => ({
        canceled: false,
        assets: [{ uri: 'file:///clip.mov', fileName: 'clip.mov' }]
      }),
      launchFiles: async () => ({
        canceled: false,
        assets: [{ uri: 'file:///archive.zip', name: 'archive.zip', mimeType: 'application/zip' }]
      }),
      readClipboardImage: async () => null,
      stageBase64: () => 'file:///clip.png',
      openFile: (uri) =>
        fakeFile(
          uri === 'file:///clip.mov'
            ? MOBILE_PICKED_FILE_MAX_BYTES
            : MOBILE_PICKED_FILE_MAX_BYTES + 1
        ),
      ownsStagedUri: (uri) => uri.startsWith('file:'),
      copyIntoCache: (uri) => uri,
      discard: (uri) => discarded.push(uri),
      reportsSkipped: () => true
    })

    const [video] = mediaPickResultSchema.parse(
      await server('native.media.pick', { source: 'videos', multiple: true })
    ).items
    expect(video).toBeDefined()
    expect(video?.mime).toBe('video/quicktime')
    expect(video?.byteLength).toBe(MOBILE_PICKED_FILE_MAX_BYTES)
    expect(
      mediaReadParamsSchema.safeParse({
        handle: video?.handle,
        offset: MOBILE_PICKED_FILE_MAX_BYTES - 1,
        length: 1
      }).success
    ).toBe(true)

    await expect(
      server('native.media.pick', { source: 'files', multiple: true })
    ).rejects.toMatchObject({ code: 'native_media_too_large' })
    expect(discarded).toEqual(['file:///archive.zip'])
  })
})
