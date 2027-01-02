import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  encodeChatAttachmentShareRelativePath,
  encodeTerminalArtifactShareRelativePath,
  parseChatAttachmentShareRelativePath,
  parseTerminalArtifactShareRelativePath
} from '../../../../../shared/native-chat/attachments/chat-attachment-file-share-ref'
import { setAgentSessionAttachmentStore } from '../../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { RpcContext } from '../../core'
import {
  readFileOrVirtualShareChunk,
  statFileOrVirtualShareTarget
} from './files-attachment-share-bridge'

vi.mock('../structured-sessions/creation/structured-agent-session-gate', () => ({
  requireInstalledStructuredHost: vi.fn(async () => {})
}))

const UPLOAD_ID = '550e8400-e29b-41d4-a716-446655440000'

describe('virtual attachment and terminal artifact share bridge', () => {
  let rootDir: string | null = null

  afterEach(() => {
    setAgentSessionAttachmentStore(null)
    if (rootDir) {
      rmSync(rootDir, { recursive: true, force: true })
      rootDir = null
    }
  })

  it('round-trips valid attachment and artifact share refs and refuses traversal or part files', () => {
    const posixPath = `/Users/xpy/Library/Application Support/orca/agent-session-attachments/${UPLOAD_ID}/演示 视频.mp4`
    const encodedPosix = encodeChatAttachmentShareRelativePath(posixPath)
    expect(encodedPosix?.startsWith(`__orca_chat_attachment__/${UPLOAD_ID}/`)).toBe(true)
    expect(encodedPosix?.endsWith('/演示 视频.mp4')).toBe(true)
    expect(parseChatAttachmentShareRelativePath(encodedPosix!)).toEqual({
      uploadId: UPLOAD_ID,
      name: '演示 视频.mp4',
      attachmentPath: posixPath
    })
    // Legacy 2-segment form remains accepted for local store reads.
    expect(
      parseChatAttachmentShareRelativePath(`__orca_chat_attachment__/${UPLOAD_ID}/clip.mov`)
    ).toEqual({
      uploadId: UPLOAD_ID,
      name: 'clip.mov',
      attachmentPath: null
    })

    const winPath = `C:\\Users\\xpy\\AppData\\Roaming\\orca\\agent-session-attachments\\${UPLOAD_ID}\\clip.mov`
    const encodedWin = encodeChatAttachmentShareRelativePath(winPath)
    expect(encodedWin?.endsWith('/clip.mov')).toBe(true)
    expect(parseChatAttachmentShareRelativePath(encodedWin!)).toEqual({
      uploadId: UPLOAD_ID,
      name: 'clip.mov',
      attachmentPath: winPath
    })
    // Tampering with trailing filename breaks consistency check.
    expect(
      parseChatAttachmentShareRelativePath(encodedWin!.replace('clip.mov', 'other.mov'))
    ).toBeNull()

    expect(
      encodeChatAttachmentShareRelativePath(
        `/tmp/agent-session-attachments/${UPLOAD_ID}/.upload.part`
      )
    ).toBeNull()
    expect(
      parseChatAttachmentShareRelativePath(`__orca_chat_attachment__/${UPLOAD_ID}/../secret.txt`)
    ).toBeNull()
    expect(
      parseChatAttachmentShareRelativePath(`__orca_chat_attachment__/not-a-uuid/clip.mp4`)
    ).toBeNull()

    const encodedArtifact = encodeTerminalArtifactShareRelativePath(
      'grant-123',
      '/tmp/test runs/录像 01.mp4'
    )
    expect(encodedArtifact?.endsWith('/录像 01.mp4')).toBe(true)
    expect(parseTerminalArtifactShareRelativePath(encodedArtifact!)).toEqual({
      grantId: 'grant-123',
      absolutePath: '/tmp/test runs/录像 01.mp4'
    })
    // Tampering with trailing filename breaks basename consistency check.
    expect(
      parseTerminalArtifactShareRelativePath(encodedArtifact!.replace('录像 01.mp4', 'other.mp4'))
    ).toBeNull()
  })

  it('streams committed chat attachments strictly within storeDir and blocks symlinks and teammates', async () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-attach-share-'))
    const storeRoot = join(rootDir, 'agent-session-attachments')
    const uploadDir = join(storeRoot, UPLOAD_ID)
    mkdirSync(uploadDir, { recursive: true })
    const payload = Buffer.from('00000018ftypmp42DEMO-VIDEO-BYTES')
    writeFileSync(join(uploadDir, 'demo.mp4'), payload)

    const outside = join(rootDir, 'outside.mp4')
    writeFileSync(outside, 'secret')
    symlinkSync(outside, join(uploadDir, 'escape.mp4'))

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only rootDir and whenWritten read by bridge.
    setAgentSessionAttachmentStore({
      rootDir: storeRoot,
      whenWritten: async () => {}
    } as never)

    const statRuntimeFile = vi.fn(async () => ({ size: 0, isDirectory: false, mtime: 0, mode: 0 }))
    const readFileExplorerChunk = vi.fn(async () => ({
      contentBase64: '',
      bytesRead: 0,
      eof: true
    }))
    const statTerminalArtifact = vi.fn(async () => ({ size: 42, isDirectory: false, mtime: 100 }))
    const readTerminalArtifactChunk = vi.fn(async () => ({
      contentBase64: Buffer.from('artifact').toString('base64'),
      bytesRead: 8,
      eof: true
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RpcContext stub exercising only attachment/artifact bridge.
    const ownerCtx = {
      clientId: 'mobile-1',
      runtime: {
        statRuntimeFile,
        readFileExplorerChunk,
        statTerminalArtifact,
        readTerminalArtifactChunk
      }
    } as unknown as RpcContext

    const rel = encodeChatAttachmentShareRelativePath(join(uploadDir, 'demo.mp4'))!
    const stat = await statFileOrVirtualShareTarget(
      { worktree: 'id:wt-1', relativePath: rel },
      ownerCtx,
      { allowProjectFolderLinks: true }
    )
    expect(stat).toMatchObject({ size: payload.byteLength, isDirectory: false })
    expect(statRuntimeFile).not.toHaveBeenCalled()

    const chunk1 = await readFileOrVirtualShareChunk(
      { worktree: 'id:wt-1', relativePath: rel, offset: 0, length: 12 },
      ownerCtx,
      { allowProjectFolderLinks: true }
    )
    const chunk2 = await readFileOrVirtualShareChunk(
      { worktree: 'id:wt-1', relativePath: rel, offset: 12, length: 64 },
      ownerCtx,
      { allowProjectFolderLinks: true }
    )
    expect(chunk1.eof).toBe(false)
    expect(chunk2.eof).toBe(true)
    expect(
      Buffer.concat([
        Buffer.from(chunk1.contentBase64, 'base64'),
        Buffer.from(chunk2.contentBase64, 'base64')
      ])
    ).toEqual(payload)

    // Symlink escaping the attachment store root is refused.
    const symlinkRel = `__orca_chat_attachment__/${UPLOAD_ID}/escape.mp4`
    await expect(
      statFileOrVirtualShareTarget({ worktree: 'id:wt-1', relativePath: symlinkRel }, ownerCtx, {
        allowProjectFolderLinks: true
      })
    ).rejects.toThrow()

    // Terminal artifact virtual path delegates strictly to grant-checked terminal artifact RPCs.
    const artRel = encodeTerminalArtifactShareRelativePath('grant-9', '/tmp/recording.mp4')!
    await expect(
      statFileOrVirtualShareTarget({ worktree: 'id:wt-1', relativePath: artRel }, ownerCtx, {
        allowProjectFolderLinks: true
      })
    ).resolves.toMatchObject({ size: 42, isDirectory: false })
    expect(statTerminalArtifact).toHaveBeenCalledWith(
      'id:wt-1',
      'grant-9',
      '/tmp/recording.mp4',
      'mobile-1'
    )
    await readFileOrVirtualShareChunk(
      { worktree: 'id:wt-1', relativePath: artRel, offset: 0, length: 16 },
      ownerCtx,
      { allowProjectFolderLinks: true }
    )
    expect(readTerminalArtifactChunk).toHaveBeenCalledWith(
      'id:wt-1',
      'grant-9',
      '/tmp/recording.mp4',
      0,
      16,
      'mobile-1'
    )

    // Folder-confined teammate caller never bypasses worktree confinement into attachment store.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub models a bot-share teammate caller scope.
    const teammateCtx = {
      ...ownerCtx,
      callerScope: { kind: 'bot-share', botId: 'bot-1', accountId: 'acct-2' }
    } as unknown as RpcContext
    await statFileOrVirtualShareTarget({ worktree: 'id:wt-1', relativePath: rel }, teammateCtx, {
      allowProjectFolderLinks: false
    })
    expect(statRuntimeFile).toHaveBeenCalledWith('id:wt-1', rel, {
      allowProjectFolderLinks: false
    })
  })
})
