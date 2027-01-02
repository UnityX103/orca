import { describe, expect, it } from 'vitest'
import {
  encodeChatAttachmentShareRelativePath,
  encodeTerminalArtifactShareRelativePath
} from '../../../../shared/native-chat/attachments/chat-attachment-file-share-ref'
import { MAX_FILE_RANGE_READ_BYTES } from '../../../../shared/file-content/file-range-read'
import { RelayedPhoneReplies } from '../../mobile-desktop-relay/relayed-phone-replies'
import { translateRelayedMobileVirtualFileRequest } from './runtime-rpc-mobile-relay-virtual-file'

const UPLOAD_ID = '550e8400-e29b-41d4-a716-446655440000'
const WIN_SCRATCH_ZIP =
  'C:\\Users\\27258\\AppData\\Roaming\\orca\\chat-scratch\\c8f792458aaeda52c8a8fe606f1bba73\\issue-227-rebake-r1.zip'
const WIN_ATTACHMENT_MP4 = `C:\\Users\\27258\\AppData\\Roaming\\orca\\agent-session-attachments\\${UPLOAD_ID}\\issue-227-rebake-r1.mp4`

describe('translateRelayedMobileVirtualFileRequest', () => {
  it('translates remote Windows chat-scratch terminal artifact stat/readChunk into standard terminal artifact RPCs', () => {
    const relativePath = encodeTerminalArtifactShareRelativePath('grant-win-1', WIN_SCRATCH_ZIP)!
    const statReq = {
      id: 'req-stat-1',
      authToken: 'test-token',
      method: 'files.stat',
      params: { worktree: 'id:folder:bot-13', relativePath },
      executionHost: 'runtime:env-win'
    }
    const statRaw = JSON.stringify({ ...statReq, deviceToken: 'tok-desktop' })
    const statTranslated = translateRelayedMobileVirtualFileRequest(statReq, statRaw)
    expect(statTranslated.rewriteResult).toBeUndefined()
    expect(statTranslated.request.method).toBe('files.statTerminalArtifact')
    expect(statTranslated.request.params).toEqual({
      worktree: 'id:folder:bot-13',
      grantId: 'grant-win-1',
      absolutePath: WIN_SCRATCH_ZIP
    })
    expect(JSON.parse(statTranslated.rawMessage)).toMatchObject({
      id: 'req-stat-1',
      deviceToken: 'tok-desktop',
      method: 'files.statTerminalArtifact',
      params: {
        worktree: 'id:folder:bot-13',
        grantId: 'grant-win-1',
        absolutePath: WIN_SCRATCH_ZIP
      }
    })

    const chunkReq = {
      id: 'req-chunk-1',
      authToken: 'test-token',
      method: 'files.readChunk',
      params: { worktree: 'id:folder:bot-13', relativePath, offset: 0, length: 384 * 1024 },
      executionHost: 'runtime:env-win'
    }
    const chunkTranslated = translateRelayedMobileVirtualFileRequest(
      chunkReq,
      JSON.stringify(chunkReq)
    )
    expect(chunkTranslated.rewriteResult).toBeUndefined()
    expect(chunkTranslated.request.method).toBe('files.readTerminalArtifactChunk')
    expect(chunkTranslated.request.params).toEqual({
      worktree: 'id:folder:bot-13',
      grantId: 'grant-win-1',
      absolutePath: WIN_SCRATCH_ZIP,
      offset: 0,
      length: 384 * 1024
    })
  })

  it('translates remote chat attachment stat/readChunk via agentSessionAttachment.readTextChunk with 256 KiB cap and reply rewriting', () => {
    const relativePath = encodeChatAttachmentShareRelativePath(WIN_ATTACHMENT_MP4)!
    const statReq = {
      id: 'req-att-stat',
      authToken: 'test-token',
      method: 'files.stat',
      params: { worktree: 'id:folder:bot-13', relativePath },
      executionHost: 'runtime:env-win'
    }
    const statTranslated = translateRelayedMobileVirtualFileRequest(
      statReq,
      JSON.stringify(statReq)
    )
    expect(statTranslated.request.method).toBe('agentSessionAttachment.readTextChunk')
    expect(statTranslated.request.params).toEqual({
      path: WIN_ATTACHMENT_MP4,
      offset: 0,
      length: 1
    })

    const replies = new RelayedPhoneReplies(() => 1)
    replies.noteForwarded('req-att-stat', {
      method: statTranslated.request.method,
      rewriteResult: statTranslated.rewriteResult
    })
    const statReply = replies.text(
      JSON.stringify({
        id: 'req-att-stat',
        ok: true,
        result: {
          size: 9_680_321,
          snapshot: 'snap-aaa',
          contentBase64: 'AA==',
          bytesRead: 1,
          eof: false
        }
      })
    )
    const parsedStat = JSON.parse(statReply!.frame).result
    expect(parsedStat).toMatchObject({ size: 9_680_321, isDirectory: false })
    expect(Number.isSafeInteger(parsedStat.mtime) && parsedStat.mtime > 0).toBe(true)

    const chunkReq = {
      id: 'req-att-chunk',
      authToken: 'test-token',
      method: 'files.readChunk',
      params: { worktree: 'id:folder:bot-13', relativePath, offset: 0, length: 384 * 1024 },
      executionHost: 'runtime:env-win'
    }
    const chunkTranslated = translateRelayedMobileVirtualFileRequest(
      chunkReq,
      JSON.stringify(chunkReq)
    )
    expect(chunkTranslated.request.method).toBe('agentSessionAttachment.readTextChunk')
    expect(chunkTranslated.request.params).toEqual({
      path: WIN_ATTACHMENT_MP4,
      offset: 0,
      length: MAX_FILE_RANGE_READ_BYTES
    })

    replies.noteForwarded('req-att-chunk', {
      method: chunkTranslated.request.method,
      rewriteResult: chunkTranslated.rewriteResult
    })
    const chunkReply = replies.text(
      JSON.stringify({
        id: 'req-att-chunk',
        ok: true,
        result: {
          size: 9_680_321,
          snapshot: 'snap-aaa',
          contentBase64: 'AAAA',
          bytesRead: 3,
          eof: false
        }
      })
    )
    const parsedChunk = JSON.parse(chunkReply!.frame).result
    expect(parsedChunk).toEqual({
      contentBase64: 'AAAA',
      bytesRead: 3,
      eof: false,
      size: 9_680_321,
      mtime: parsedStat.mtime
    })

    // A changed snapshot produces a different mtime so client-side mid-download verification rejects torn files.
    const editedStat = statTranslated.rewriteResult!({ size: 9_680_321, snapshot: 'snap-bbb' })
    expect(editedStat?.mtime).not.toBe(parsedStat.mtime)
  })

  it('leaves normal workspace reads and malformed virtual tokens untouched', () => {
    const normalReq = {
      id: 'req-normal',
      authToken: 'test-token',
      method: 'files.stat',
      params: { worktree: 'id:wt-1', relativePath: 'src/index.ts' }
    }
    const normalRaw = JSON.stringify(normalReq)
    expect(translateRelayedMobileVirtualFileRequest(normalReq, normalRaw)).toEqual({
      request: normalReq,
      rawMessage: normalRaw
    })

    const tamperedReq = {
      id: 'req-tampered',
      authToken: 'test-token',
      method: 'files.stat',
      params: {
        worktree: 'id:wt-1',
        relativePath: '__orca_terminal_artifact__/grant-1/not-matching/evil.zip'
      }
    }
    const tamperedRaw = JSON.stringify(tamperedReq)
    expect(translateRelayedMobileVirtualFileRequest(tamperedReq, tamperedRaw)).toEqual({
      request: tamperedReq,
      rawMessage: tamperedRaw
    })
  })
})
