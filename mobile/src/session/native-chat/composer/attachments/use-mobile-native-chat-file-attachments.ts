import { createNonSecureContextUuid as createUuidV4 } from '../../../../../../src/shared/identifiers/non-secure-context-uuid'
import { CLIPBOARD_IMAGE_MAX_SOURCE_BYTES } from '../../../../../../src/shared/clipboard/clipboard-image'
import { isAgentConvertibleImagePath } from '../../../../../../src/shared/native-chat/input/composer/agent-inline-image-types'
import {
  useMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs,
  mobileNativeChatDraftDestination,
  type MobileNativeChatDraftDestination
} from '../drafts/mobile-native-chat-draft-inputs'
import { useCallback } from 'react'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { useMediaPicker } from '../../../../platform/media-picking/media-picker'
import type {
  MobileFileSource,
  PickedMobileFile,
  StagedMobileFile
} from '../../../../platform/media-picking/media-picker-contract'
import {
  decodeBase64Bytes,
  encodeBase64Bytes
} from '../../../../transport/encryption/base64-byte-codec'
import { agentSessionPastedTextName } from '../../../../../../src/shared/agent-session/agent-session-attachments'
import { BRIDGE_MEDIA_READ_MAX_BYTES } from '../../../../mobile-web-shell/bridge/native-capabilities/bridge-media-verbs'
import { MobileImageBase64Accumulator } from '../../../../files/attachments/mobile-image-base64-accumulator'
import {
  uploadMobileAgentSessionAttachment,
  uploadStagedMobileAgentSessionAttachment
} from '../../../../files/attachments/mobile-agent-session-attachment-upload'
import { agentReadablePickedFile } from '../../../../files/attachments/mobile-agent-image-fit'
import {
  uploadPickedNativeChatFiles,
  uploadStagedNativeChatFiles,
  type PendingNativeChatFile
} from './mobile-native-chat-file-attachment'

type ShowToast = (message: string, durationMs?: number) => void

export type MobileNativeChatFileAttachments = {
  readonly files: readonly PendingNativeChatFile[]
  readonly uploading: boolean
  readonly attachFiles: () => Promise<void>
  readonly attachVideos: () => Promise<void>
  /** Stores a long paste as a "Pasted text" file, as desktop does; null when no upload can start. */
  readonly attachPastedText: ((text: string) => Promise<void>) | null
  // Drop only files removed or carried by this send; attachments added while sending must survive.
  readonly removeFiles: (
    ids: readonly string[],
    destination?: MobileNativeChatDraftDestination
  ) => void
  /** Returns carried files after a refused send, keeping any attached since. */
  readonly restoreFiles: (
    restored: readonly PendingNativeChatFile[],
    destination?: MobileNativeChatDraftDestination
  ) => void
}

async function readStagedFileAsBase64(file: StagedMobileFile): Promise<string> {
  const accumulator = new MobileImageBase64Accumulator()
  let offset = 0
  for (;;) {
    const length = Math.max(1, Math.min(BRIDGE_MEDIA_READ_MAX_BYTES, file.byteLength - offset))
    const chunk = await file.read(offset, length)
    const bytes = decodeBase64Bytes(chunk.base64)
    accumulator.append(bytes)
    offset += bytes.byteLength
    if (chunk.eof) {
      break
    }
    if (bytes.byteLength === 0) {
      throw new Error('The phone stopped reading the file before it ended')
    }
  }
  return accumulator.finish()
}

export function useMobileNativeChatFileAttachments(args: {
  client: RpcClient | null
  sessionId: string | null
  scopeKey: string | null
  enabled: boolean
  showToast: ShowToast
  /** False once the draft holds all it can send: the pick stops before reading more. */
  admits?: () => boolean
}): MobileNativeChatFileAttachments {
  const { client, sessionId, scopeKey, enabled, showToast, admits } = args

  const picker = useMediaPicker()
  const files = useMobileNativeChatDraftInputs(scopeKey, 'files')
  const pending = useMobileNativeChatDraftInputs(scopeKey, 'pending') ?? 0

  const updateScope = useCallback(
    (
      scope: string | MobileNativeChatDraftDestination,
      next: (current: readonly PendingNativeChatFile[]) => readonly PendingNativeChatFile[]
    ) =>
      updateMobileNativeChatDraftInputs(scope, (current) => ({
        ...current,
        files: next(current.files)
      })),
    []
  )

  const attach = useCallback(
    async (picked: () => AsyncIterable<PickedMobileFile>): Promise<void> => {
      const scope = scopeKey
      if (!client || !sessionId || !scope || !enabled) {
        return
      }
      const destination = mobileNativeChatDraftDestination(scope)
      updateMobileNativeChatDraftInputs(destination, (current) => ({
        ...current,
        pending: (current.pending ?? 0) + 1
      }))
      try {
        await uploadPickedNativeChatFiles({
          canContinue: () => destination.active && admits?.() !== false,
          picked: picked(),
          upload: async (picked) => {
            const file = await agentReadablePickedFile(picked)
            return uploadMobileAgentSessionAttachment(client, {
              sessionId,
              name: file.name,
              base64: file.base64
            })
          },
          nextId: createUuidV4,
          onPicked: (file) => updateScope(destination, (current) => [...current, file]),
          onStored: (id, stored) =>
            updateScope(destination, (current) =>
              current.map((file) =>
                file.id === id ? { ...file, name: stored.name, path: stored.path } : file
              )
            ),
          onFailed: (id) =>
            updateScope(destination, (current) => current.filter((file) => file.id !== id)),
          onError: (message) => {
            if (destination.active) {
              showToast(message)
            }
          }
        })
      } finally {
        updateMobileNativeChatDraftInputs(destination, (current) => ({
          ...current,
          pending: Math.max(0, (current.pending ?? 0) - 1)
        }))
      }
    },
    [admits, client, enabled, scopeKey, sessionId, showToast, updateScope]
  )

  const attachStaged = useCallback(
    async (source: MobileFileSource): Promise<void> => {
      const pickStagedFiles = picker.pickStagedFiles
      if (!pickStagedFiles) {
        if (source === 'files') {
          await attach(() => picker.pickFiles())
        }
        return
      }
      const scope = scopeKey
      if (!client || !sessionId || !scope || !enabled) {
        return
      }
      const destination = mobileNativeChatDraftDestination(scope)
      updateMobileNativeChatDraftInputs(destination, (current) => ({
        ...current,
        pending: (current.pending ?? 0) + 1
      }))
      try {
        await uploadStagedNativeChatFiles({
          canContinue: () => destination.active && admits?.() !== false,
          pick: () => pickStagedFiles(source),
          upload: async (staged) => {
            if (
              source === 'files' &&
              isAgentConvertibleImagePath(staged.name) &&
              staged.byteLength <= CLIPBOARD_IMAGE_MAX_SOURCE_BYTES
            ) {
              const base64 = await readStagedFileAsBase64(staged)
              const readable = await agentReadablePickedFile({
                name: staged.name,
                mime: staged.mime,
                byteLength: staged.byteLength,
                base64
              })
              return uploadMobileAgentSessionAttachment(client, {
                sessionId,
                name: readable.name,
                base64: readable.base64
              })
            }
            return uploadStagedMobileAgentSessionAttachment(client, { sessionId, file: staged })
          },
          nextId: createUuidV4,
          onPicked: (file) => updateScope(destination, (current) => [...current, file]),
          onStored: (id, stored) =>
            updateScope(destination, (current) =>
              current.map((file) =>
                file.id === id ? { ...file, name: stored.name, path: stored.path } : file
              )
            ),
          onFailed: (id) =>
            updateScope(destination, (current) => current.filter((file) => file.id !== id)),
          onError: (message) => {
            if (destination.active) {
              showToast(message)
            }
          }
        })
      } finally {
        updateMobileNativeChatDraftInputs(destination, (current) => ({
          ...current,
          pending: Math.max(0, (current.pending ?? 0) - 1)
        }))
      }
    },
    [admits, attach, client, enabled, picker, scopeKey, sessionId, showToast, updateScope]
  )

  const attachFiles = useCallback(() => attachStaged('files'), [attachStaged])
  const attachVideos = useCallback(() => attachStaged('videos'), [attachStaged])
  const attachPastedText = useCallback(
    (text: string) =>
      attach(async function* () {
        const bytes = new TextEncoder().encode(text)
        yield {
          name: agentSessionPastedTextName(Date.now(), createUuidV4()),
          mime: 'text/plain',
          byteLength: bytes.byteLength,
          base64: encodeBase64Bytes(bytes)
        }
      }),
    [attach]
  )

  const removeFiles = useCallback(
    (ids: readonly string[], destination?: MobileNativeChatDraftDestination) => {
      const target = destination ?? scopeKey
      if (target) {
        const removed = new Set(ids)
        updateScope(target, (current) => current.filter((file) => !removed.has(file.id)))
      }
    },
    [scopeKey, updateScope]
  )

  const restoreFiles = useCallback(
    (
      restored: readonly PendingNativeChatFile[],
      destination?: MobileNativeChatDraftDestination
    ) => {
      const target = destination ?? scopeKey
      if (target && restored.length > 0) {
        updateScope(target, (current) => [...current, ...restored])
      }
    },
    [scopeKey, updateScope]
  )

  const canAttach = Boolean(client && sessionId && scopeKey && enabled)
  return {
    files,
    uploading: pending > 0 || files.some((file) => file.path === null),
    attachFiles,
    attachVideos,
    attachPastedText: canAttach ? attachPastedText : null,
    removeFiles,
    restoreFiles
  }
}
