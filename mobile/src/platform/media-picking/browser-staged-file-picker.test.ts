import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_IMAGE_MAX_SOURCE_BYTES } from '../../../../src/shared/clipboard/clipboard-image'
import { MOBILE_PICKED_FILE_MAX_BYTES, MobileFileTooLargeError } from './media-picker-contract'
import { pickBrowserStagedFiles, toStagedBrowserFile } from './browser-staged-file-picker'

type ListenerMap = Map<string, Set<() => void>>

function createFakeDom(userAgent: string) {
  const inputs: FakeInput[] = []
  const windowListeners: ListenerMap = new Map()

  class FakeInput {
    type = ''
    multiple = false
    accept = ''
    style: Record<string, string> = {}
    files: File[] | null = null
    mounted = false
    clicked = false
    private readonly listeners: ListenerMap = new Map()

    addEventListener(event: string, fn: () => void) {
      const set = this.listeners.get(event) ?? new Set()
      set.add(fn)
      this.listeners.set(event, set)
    }

    removeEventListener(event: string, fn: () => void) {
      this.listeners.get(event)?.delete(fn)
    }

    dispatch(event: string) {
      for (const fn of Array.from(this.listeners.get(event) ?? [])) {
        fn()
      }
    }

    click() {
      this.clicked = true
    }

    remove() {
      this.mounted = false
    }
  }

  const fakeDocument = {
    body: {
      appendChild(node: FakeInput) {
        node.mounted = true
      }
    },
    createElement(tag: string) {
      expect(tag).toBe('input')
      const input = new FakeInput()
      inputs.push(input)
      return input
    }
  }

  const fakeWindow = {
    addEventListener(event: string, fn: () => void) {
      const set = windowListeners.get(event) ?? new Set()
      set.add(fn)
      windowListeners.set(event, set)
    },
    removeEventListener(event: string, fn: () => void) {
      windowListeners.get(event)?.delete(fn)
    },
    dispatch(event: string) {
      for (const fn of Array.from(windowListeners.get(event) ?? [])) {
        fn()
      }
    }
  }

  vi.stubGlobal('document', fakeDocument)
  vi.stubGlobal('window', fakeWindow)
  vi.stubGlobal('navigator', { userAgent, platform: 'iPhone', maxTouchPoints: 5 })
  return { inputs, fakeWindow }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('browser-staged-file-picker', () => {
  it('streams chunks via slice() without buffering whole files, infers video MIME, and enforces the 200 MB cap', async () => {
    const payload = new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04, 0x05])
    const videoFile = new File([payload], 'clip.MOV', { type: '' })
    const staged = toStagedBrowserFile(videoFile, 'videos', 0)

    expect(staged.name).toBe('clip.MOV')
    expect(staged.mime).toBe('video/quicktime')
    expect(staged.byteLength).toBe(6)

    const first = await staged.read(0, 4)
    expect(first.eof).toBe(false)
    expect(Buffer.from(first.base64, 'base64')).toEqual(Buffer.from([0, 1, 2, 3]))

    const second = await staged.read(4, 4)
    expect(second.eof).toBe(true)
    expect(Buffer.from(second.base64, 'base64')).toEqual(Buffer.from([4, 5]))

    const oversized = new File([], 'huge.mp4', { type: 'video/mp4' })
    Object.defineProperty(oversized, 'size', { value: MOBILE_PICKED_FILE_MAX_BYTES + 1 })
    expect(() => toStagedBrowserFile(oversized, 'videos', 0)).toThrow(MobileFileTooLargeError)
  })

  it('opens a mounted video/* file input synchronously and settles on change or focus-after-cancel', async () => {
    vi.useFakeTimers()
    const { inputs, fakeWindow } = createFakeDom(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'
    )

    const pickPromise = pickBrowserStagedFiles('videos')
    expect(inputs).toHaveLength(1)
    const input = inputs[0]!
    expect(input.type).toBe('file')
    expect(input.multiple).toBe(true)
    expect(input.accept).toBe('video/*')
    expect(input.mounted).toBe(true)
    expect(input.clicked).toBe(true)

    input.files = [new File([new Uint8Array([9, 8, 7])], 'demo.mp4', { type: 'video/mp4' })]
    input.dispatch('change')
    const picked = await pickPromise
    expect(picked).toHaveLength(1)
    expect(picked[0]?.name).toBe('demo.mp4')
    expect(input.mounted).toBe(false)

    // Older iOS WebKit cancels via window focus without a cancel event.
    const cancelPromise = pickBrowserStagedFiles('videos')
    const secondInput = inputs[1]!
    fakeWindow.dispatch('focus')
    await vi.advanceTimersByTimeAsync(500)
    await expect(cancelPromise).resolves.toEqual([])
    expect(secondInput.mounted).toBe(false)
  })
})

describe('media-picker.web video shell compatibility', () => {
  it('uses browser file input on iOS WKWebView when the shell lacks mediaVideos, falls back to files on older Android shells, and uses native videos when granted', async () => {
    const pickMedia = vi.fn()
    const readMedia = vi.fn()
    const releaseMedia = vi.fn()
    const nameMedia = vi.fn()
    const readMediaSkipped = vi.fn()

    let currentVerbs = {
      canPickMedia: true,
      canPickVideos: false,
      canNameMedia: false,
      canReadMediaSkipped: false,
      pickMedia,
      readMedia,
      releaseMedia,
      nameMedia,
      readMediaSkipped
    }

    vi.resetModules()
    vi.doMock('react', async (orig) => {
      const actual = await orig<typeof import('react')>()
      return {
        ...actual,
        useMemo: <T>(factory: () => T) => factory()
      }
    })
    vi.doMock(
      '../../mobile-web-shell/bridge/native-capabilities/use-native-verbs',
      async (orig) => {
        const actual =
          await orig<
            typeof import('../../mobile-web-shell/bridge/native-capabilities/use-native-verbs')
          >()
        return {
          ...actual,
          useNativeVerbs: () => currentVerbs
        }
      }
    )

    const { NativeVerbError } =
      await import('../../mobile-web-shell/bridge/native-capabilities/use-native-verbs')
    const { MobileFileTooLargeError: ReloadedTooLargeError } =
      await import('./media-picker-contract')
    const { useMediaPicker } = await import('./media-picker.web')

    // 1. Official App Store iOS shell (no mediaVideos grant): uses DOM <input accept="video/*"> synchronously.
    const iosDom = createFakeDom('Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)')
    const iosPicker = useMediaPicker()
    const iosPick = iosPicker.pickStagedFiles?.('videos')
    expect(pickMedia).not.toHaveBeenCalled()
    expect(iosDom.inputs).toHaveLength(1)
    expect(iosDom.inputs[0]?.accept).toBe('video/*')
    iosDom.inputs[0]!.files = [new File([new Uint8Array([1, 2])], 'ios.mov', { type: '' })]
    iosDom.inputs[0]!.dispatch('change')
    const iosFiles = await iosPick
    expect(iosFiles?.map((file) => [file.name, file.mime])).toEqual([
      ['ios.mov', 'video/quicktime']
    ])

    // 2. Official Android shell (no mediaVideos grant): falls back to native 'files' and reports 18 MB on too-large.
    createFakeDom(
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Mobile Safari/537.36'
    )
    pickMedia.mockRejectedValueOnce(new NativeVerbError('native_media_too_large', 'over 18 MB'))
    const androidPicker = useMediaPicker()
    let androidError: unknown = null
    try {
      await androidPicker.pickStagedFiles?.('videos')
    } catch (error) {
      androidError = error
    }
    expect(pickMedia).toHaveBeenCalledWith('files', true)
    expect(androidError).toBeInstanceOf(ReloadedTooLargeError)
    if (androidError instanceof ReloadedTooLargeError) {
      expect(androidError.maxBytes).toBe(CLIPBOARD_IMAGE_MAX_SOURCE_BYTES)
    }

    // 3. Rebuilt custom shell (mediaVideos granted): calls native 'videos' directly.
    pickMedia.mockReset()
    pickMedia.mockResolvedValueOnce([{ handle: 'h1', mime: 'video/mp4', byteLength: 1024 }])
    currentVerbs = { ...currentVerbs, canPickVideos: true }
    const modernPicker = useMediaPicker()
    const modernFiles = await modernPicker.pickStagedFiles?.('videos')
    expect(pickMedia).toHaveBeenCalledWith('videos', true)
    expect(modernFiles?.map((file) => file.mime)).toEqual(['video/mp4'])
  })
})
