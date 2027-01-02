// @vitest-environment happy-dom
import { act, create } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NativeVerbError } from '../../mobile-web-shell/bridge/native-capabilities/use-native-verbs'
import { FileShareRefusedError, type FileSharer } from './file-sharer-contract'

const mocks = vi.hoisted(() => {
  const state: {
    executionHost: string | null
    verbs: {
      canShareFiles: boolean
      canSaveFiles: boolean
      shareFile: ReturnType<typeof vi.fn>
      cancelFileShare: ReturnType<typeof vi.fn>
      saveFile: ReturnType<typeof vi.fn>
      cancelFileSave: ReturnType<typeof vi.fn>
    }
  } = {
    executionHost: null,
    verbs: {
      canShareFiles: true,
      canSaveFiles: false,
      shareFile: vi.fn(async () => {}),
      cancelFileShare: vi.fn(async () => {}),
      saveFile: vi.fn(async () => 'photos' as const),
      cancelFileSave: vi.fn(async () => {})
    }
  }
  return state
})

vi.mock('../../mobile-web-shell/bridge/native-capabilities/use-native-verbs', async (actual) => {
  const mod =
    await actual<
      typeof import('../../mobile-web-shell/bridge/native-capabilities/use-native-verbs')
    >()
  return {
    ...mod,
    useNativeVerbs: () => mocks.verbs
  }
})

vi.mock('../../navigation/workspace-execution-host', () => ({
  useWorkspaceExecutionHost: () => mocks.executionHost
}))

import { useFileSharer } from './file-sharer.web'

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)

function renderSharer(): FileSharer | null {
  let result: FileSharer | null = null
  function Probe() {
    result = useFileSharer()
    return null
  }
  act(() => {
    create(<Probe />)
  })
  return result
}

const UPLOAD_ID = '550e8400-e29b-41d4-a716-446655440000'
const ATTACHMENT_PATH = `/Users/xpy/Library/Application Support/orca/agent-session-attachments/${UPLOAD_ID}/clip.mp4`

describe('useFileSharer (.web)', () => {
  beforeEach(() => {
    mocks.executionHost = null
    mocks.verbs.canShareFiles = true
    mocks.verbs.canSaveFiles = false
    mocks.verbs.shareFile.mockReset()
    mocks.verbs.cancelFileShare.mockReset()
    mocks.verbs.saveFile.mockReset()
    mocks.verbs.cancelFileSave.mockReset()
  })

  it('uses native.file.save directly when granted by an updated shell', async () => {
    mocks.verbs.canSaveFiles = true
    mocks.verbs.saveFile.mockResolvedValue('photos')
    const sharer = renderSharer()
    expect(sharer).not.toBeNull()

    await expect(
      sharer!.save!({ attachmentPath: ATTACHMENT_PATH, worktreeId: 'wt-1' })
    ).resolves.toBe('photos')
    expect(mocks.verbs.saveFile).toHaveBeenCalledWith({ attachmentPath: ATTACHMENT_PATH })
    expect(mocks.verbs.shareFile).not.toHaveBeenCalled()
  })

  it('falls back to virtual attachment and artifact share paths on already-installed shells rejecting attachmentPath', async () => {
    mocks.verbs.canSaveFiles = false
    mocks.verbs.canShareFiles = true
    mocks.verbs.shareFile.mockImplementation(async (params: Record<string, unknown>) => {
      if ('attachmentPath' in params || 'absolutePath' in params) {
        throw new NativeVerbError('native_verb_params', 'unsupported params on old shell')
      }
    })
    const sharer = renderSharer()

    await expect(
      sharer!.save!({ attachmentPath: ATTACHMENT_PATH, worktreeId: 'wt-1' })
    ).resolves.toBe('sheet')
    expect(mocks.verbs.shareFile).toHaveBeenNthCalledWith(1, { attachmentPath: ATTACHMENT_PATH })
    expect(mocks.verbs.shareFile.mock.calls[1]?.[0]).toMatchObject({ worktreeId: 'wt-1' })
    expect(String(mocks.verbs.shareFile.mock.calls[1]?.[0]?.relativePath)).toMatch(
      new RegExp(`^__orca_chat_attachment__/${UPLOAD_ID}/[^/]+/clip\\.mp4$`)
    )

    mocks.verbs.shareFile.mockClear()
    await expect(
      sharer!.save!({
        worktreeId: 'wt-1',
        absolutePath: '/tmp/out/recording.mp4',
        grantId: 'grant-42'
      })
    ).resolves.toBe('sheet')
    expect(mocks.verbs.shareFile).toHaveBeenCalledTimes(2)
    expect(mocks.verbs.shareFile.mock.calls[1]?.[0]).toMatchObject({
      worktreeId: 'wt-1'
    })
    expect(String(mocks.verbs.shareFile.mock.calls[1]?.[0]?.relativePath)).toMatch(
      /^__orca_terminal_artifact__\/grant-42\/.+\/recording\.mp4$/
    )
  })

  it('maps Photos permission denial and size limit refusals to FileShareRefusedError', async () => {
    mocks.verbs.canSaveFiles = true
    mocks.verbs.saveFile.mockRejectedValueOnce(
      new NativeVerbError('native_image_permission_denied', 'denied')
    )
    const sharer = renderSharer()
    await expect(
      sharer!.save!({ worktreeId: 'wt-1', relativePath: 'clip.mp4' })
    ).rejects.toBeInstanceOf(FileShareRefusedError)

    mocks.verbs.saveFile.mockRejectedValueOnce(
      new NativeVerbError('native_media_too_large', 'too large')
    )
    await expect(
      sharer!.save!({ worktreeId: 'wt-1', relativePath: 'huge.mp4' })
    ).rejects.toBeInstanceOf(FileShareRefusedError)
  })
})
