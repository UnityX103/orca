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
  SearchX: () => null,
  WifiOff: () => null
}))

vi.mock('../../platform/file-sharing/file-sharer', () => ({
  useFileSharer: () => mocks.sharer
}))

vi.mock('../../platform/haptics/haptics', () => ({
  triggerError: vi.fn()
}))

vi.mock('../../mobile-web-shell/bridge/page-lifecycle/bridge-app-inactive', () => ({
  onPageAppInactive: () => () => {}
}))

vi.mock('../../components/feedback/MobileStateView', () => ({
  MobileStateView: (props: MockStateViewProps) => {
    mocks.lastStateView = props
    return null
  }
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
})
