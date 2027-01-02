// @vitest-environment happy-dom
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileSharer } from '../../platform/file-sharing/file-sharer-contract'

type MockStateViewProps = {
  title?: string
  message?: string | null
  details?: string | null
  action?: { label: string; onPress: () => void } | null
}

const mocks = vi.hoisted(() => {
  const state: {
    sharer: FileSharer | null
    lastStateView: MockStateViewProps | null
  } = {
    sharer: null,
    lastStateView: null
  }
  return state
})

function readLastStateView(): MockStateViewProps | null {
  return mocks.lastStateView
}

vi.mock('react-native', () => ({
  Platform: {
    OS: 'web',
    select: <T,>(values: { web?: T; default?: T }) => values.web ?? values.default
  },
  StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 },
  View: 'View',
  Text: 'Text',
  Pressable: 'Pressable',
  ActivityIndicator: 'ActivityIndicator'
}))

vi.mock('lucide-react-native', () => ({
  CircleAlert: () => null,
  Download: () => null,
  Highlighter: () => null,
  SearchX: () => null,
  WifiOff: () => null
}))

vi.mock('../../platform/file-sharing/file-sharer', () => ({
  useFileSharer: () => mocks.sharer
}))

vi.mock('../../platform/haptics/haptics', () => ({
  triggerError: vi.fn(),
  triggerSelection: vi.fn()
}))

vi.mock('../../mobile-web-shell/bridge/page-lifecycle/bridge-app-inactive', () => ({
  onPageAppInactive: () => () => {}
}))

vi.mock('../../components/feedback/MobileStateView', () => ({
  MobileStateButton: () => null,
  MobileStateView: (props: MockStateViewProps) => {
    mocks.lastStateView = props
    return null
  }
}))

vi.mock('../../components/feedback/TransientToast', () => ({
  TransientToast: () => null,
  useTransientToast: () => ({ message: null, showToast: vi.fn() })
}))

import { MobileMediaPlayback } from './MobileMediaPlayback'

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)

describe('MobileMediaPlayback', () => {
  let renderer: ReactTestRenderer | null = null

  beforeEach(() => {
    mocks.sharer = null
    mocks.lastStateView = null
  })

  afterEach(() => {
    if (renderer) {
      act(() => {
        renderer?.unmount()
      })
      renderer = null
    }
  })

  it('passes blob: video URIs verbatim without media fragments that break iOS WKWebView', () => {
    const blobUri = 'blob:orca-mobile-web://session-1/0a78e202-5f83-4589-8005-635a7aef0de1'
    act(() => {
      renderer = create(
        <MobileMediaPlayback uri={blobUri} mimeType="video/mp4" title="ztt_sms_acceptance.mp4" />
      )
    })

    const video = renderer!.root.findByType('video')
    expect(video.props.src).toBe(blobUri)
    expect(video.props.src).not.toContain('#t=')
    expect(video.props.playsInline).toBe(true)
    expect(video.props.controlsList).toBe('nodownload')
  })

  it('shows MediaError diagnostics and a Share fallback for worktree media, while omitting Share for terminalArtifact media', async () => {
    const share = vi.fn(async () => {})
    const cancel = vi.fn()
    mocks.sharer = { share, cancel }

    const blobUri = 'blob:orca-mobile-web://session-1/video-2'
    act(() => {
      renderer = create(
        <MobileMediaPlayback
          uri={blobUri}
          mimeType="video/mp4"
          title="ztt_sms_acceptance.mp4"
          shareTarget={{ worktreeId: 'wt-1', relativePath: 'TestTemp/ztt_sms_acceptance.mp4' }}
        />
      )
    })

    const video = renderer!.root.findByType('video')
    act(() => {
      video.props.onError({ currentTarget: { error: { code: 4 } } })
    })

    expect(readLastStateView()?.details).toBe(
      'MediaError 4 (MEDIA_ERR_SRC_NOT_SUPPORTED) · video/mp4'
    )
    expect(readLastStateView()?.action).toMatchObject({ label: 'Share' })

    await act(async () => {
      readLastStateView()?.action?.onPress()
      await Promise.resolve()
    })
    expect(share).toHaveBeenCalledWith({
      worktreeId: 'wt-1',
      relativePath: 'TestTemp/ztt_sms_acceptance.mp4'
    })

    mocks.lastStateView = null
    act(() => {
      renderer?.unmount()
      renderer = create(
        <MobileMediaPlayback
          uri={blobUri}
          mimeType="video/mp4"
          title="ztt_sms_acceptance.mp4"
          shareTarget={null}
        />
      )
    })
    const artifactVideo = renderer!.root.findByType('video')
    act(() => {
      artifactVideo.props.onError({ currentTarget: { error: { code: 4 } } })
    })
    expect(readLastStateView()?.action).toBeNull()
  })

  it('switches video on horizontal swipe across the video body while ignoring bottom controls scrubber drags', () => {
    const onPrevious = vi.fn()
    const onNext = vi.fn()
    const blobUri = 'blob:orca-mobile-web://session-1/video-swipe'
    act(() => {
      renderer = create(
        <MobileMediaPlayback
          uri={blobUri}
          mimeType="video/mp4"
          title="demo.mp4"
          swipe={{ onPrevious, onNext }}
        />
      )
    })

    const stage = renderer!.root.find(
      (node) => node.type === 'div' && typeof node.props.onPointerDown === 'function'
    )
    const fakeVideo = document.createElement('video')
    fakeVideo.getBoundingClientRect = () =>
      ({
        top: 100,
        bottom: 400,
        left: 0,
        right: 390,
        width: 390,
        height: 300,
        x: 0,
        y: 100,
        toJSON: () => ({})
      }) as DOMRect

    const makeEvent = (clientX: number, clientY: number, timeStamp: number) => ({
      pointerId: 1,
      clientX,
      clientY,
      timeStamp,
      target: fakeVideo,
      currentTarget: { setPointerCapture: () => {} }
    })

    // Drag in the bottom 72px video control bar (y=360 inside 100..400): must NOT trigger swipe.
    act(() => stage.props.onPointerDown(makeEvent(260, 360, 100)))
    act(() => stage.props.onPointerMove(makeEvent(140, 360, 150)))
    act(() => stage.props.onPointerUp(makeEvent(140, 360, 200)))
    expect(onNext).not.toHaveBeenCalled()

    // Drag across the main video surface (y=220): leftward swipe triggers onNext.
    act(() => stage.props.onPointerDown(makeEvent(260, 220, 300)))
    act(() => stage.props.onPointerMove(makeEvent(150, 224, 350)))
    act(() => stage.props.onPointerUp(makeEvent(150, 224, 400)))
    expect(onNext).toHaveBeenCalledTimes(1)

    // Rightward swipe triggers onPrevious.
    act(() => stage.props.onPointerDown(makeEvent(120, 220, 500)))
    act(() => stage.props.onPointerMove(makeEvent(230, 222, 550)))
    act(() => stage.props.onPointerUp(makeEvent(230, 222, 600)))
    expect(onPrevious).toHaveBeenCalledTimes(1)
  })

  it('offers a direct Save to device button on video playback that invokes sharer.save for chat attachments', async () => {
    const save = vi.fn(async () => 'photos' as const)
    const share = vi.fn(async () => {})
    const cancel = vi.fn()
    mocks.sharer = { share, save, cancel }

    const target = {
      attachmentPath:
        '/Users/xpy/Library/Application Support/orca/agent-session-attachments/550e8400-e29b-41d4-a716-446655440000/demo.mp4',
      worktreeId: 'wt-1'
    }
    act(() => {
      renderer = create(
        <MobileMediaPlayback
          uri="blob:orca-mobile-web://session-1/video-save"
          mimeType="video/mp4"
          title="demo.mp4"
          shareTarget={target}
        />
      )
    })

    const saveButton = renderer!.root.find(
      (node) => node.type === 'Pressable' && node.props.accessibilityLabel === 'Save to device'
    )
    await act(async () => {
      saveButton.props.onPress()
      await Promise.resolve()
    })
    expect(save).toHaveBeenCalledWith(target)
  })
})
