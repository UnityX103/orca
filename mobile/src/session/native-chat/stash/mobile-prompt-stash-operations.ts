import { AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT } from '../../../../../src/shared/agent-session/agent-session-attachments'
import { createNonSecureContextUuid } from '../../../../../src/shared/identifiers/non-secure-context-uuid'
import {
  parsePromptStashEntry,
  type PromptStashDraft,
  type PromptStashEntry,
  type PromptStashSourceMeta
} from '../../../../../src/shared/native-chat/prompt-stash/prompt-stash-types'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'
import {
  addMobileNativeChatDraftImages,
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs,
  removeMobileNativeChatDraftImages
} from '../composer/drafts/mobile-native-chat-draft-inputs'
import {
  editMobileNativeChatDraft,
  readMobileNativeChatDraftText
} from '../composer/drafts/mobile-native-chat-draft-store'

export type MobilePromptStashRpcSender = Pick<UnvalidatedRpcRequestPort, 'sendRequest'>

export class MobilePromptStashHostUnsupportedError extends Error {
  constructor() {
    super('Prompt stash needs a newer version of Orca on this host.')
    this.name = 'MobilePromptStashHostUnsupportedError'
  }
}

function parseEntries(raw: unknown): PromptStashEntry[] {
  if (!Array.isArray(raw)) {
    return []
  }
  return raw.flatMap((item) => parsePromptStashEntry(item) ?? [])
}

function unwrapRecordOrThrow(
  response: Awaited<ReturnType<MobilePromptStashRpcSender['sendRequest']>>
): Record<string, unknown> | null {
  if (!response.ok) {
    if (response.error.code === 'method_not_found') {
      throw new MobilePromptStashHostUnsupportedError()
    }
    throw new Error(response.error.message || 'Prompt stash request failed')
  }
  const value = response.result
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

export async function listMobilePromptStash(
  client: MobilePromptStashRpcSender,
  worktreeId: string
): Promise<PromptStashEntry[]> {
  const result = unwrapRecordOrThrow(
    await client.sendRequest(
      'promptStash.list',
      { worktree: worktreeId },
      { failWhenDisconnected: true }
    )
  )
  return parseEntries(result?.entries)
}

export async function createMobilePromptStashEntry(
  client: MobilePromptStashRpcSender,
  args: {
    worktreeId: string
    text: string
    images?: readonly { id?: string; path: string; connectionId?: string }[]
    source?: PromptStashSourceMeta
  }
): Promise<
  | {
      readonly ok: true
      readonly entry: PromptStashEntry
      readonly entries: readonly PromptStashEntry[]
    }
  | { readonly ok: false; readonly reason: 'full' }
> {
  const images = (args.images ?? [])
    .filter((image) => image.path.length > 0)
    .map((image) => ({
      id: image.id?.trim() || createNonSecureContextUuid(),
      path: image.path,
      ...(image.connectionId ? { connectionId: image.connectionId } : {})
    }))
  const result = unwrapRecordOrThrow(
    await client.sendRequest(
      'promptStash.create',
      {
        worktree: args.worktreeId,
        draft: {
          text: args.text.trimEnd(),
          images
        },
        ...(args.source ? { source: args.source } : {})
      },
      { failWhenDisconnected: true }
    )
  )
  if (result?.ok === false && result.reason === 'full') {
    return { ok: false, reason: 'full' }
  }
  const entry = parsePromptStashEntry(result?.entry)
  if (result?.ok !== true || !entry) {
    throw new Error('Could not save stash entry')
  }
  return { ok: true, entry, entries: parseEntries(result.entries) }
}

export async function updateMobilePromptStashEntry(
  client: MobilePromptStashRpcSender,
  args: {
    worktreeId: string
    entryId: string
    draft: PromptStashDraft
  }
): Promise<
  | {
      readonly ok: true
      readonly entry: PromptStashEntry
      readonly entries: readonly PromptStashEntry[]
    }
  | { readonly ok: false; readonly reason: 'not_found' }
> {
  const result = unwrapRecordOrThrow(
    await client.sendRequest(
      'promptStash.update',
      {
        worktree: args.worktreeId,
        entryId: args.entryId,
        draft: {
          text: args.draft.text.trimEnd(),
          ...(args.draft.pastedTextFiles ? { pastedTextFiles: args.draft.pastedTextFiles } : {}),
          ...(args.draft.pastedTextUnavailable
            ? { pastedTextUnavailable: args.draft.pastedTextUnavailable }
            : {}),
          images: [...args.draft.images]
        }
      },
      { failWhenDisconnected: true }
    )
  )
  if (result?.ok === false && result.reason === 'not_found') {
    return { ok: false, reason: 'not_found' }
  }
  const entry = parsePromptStashEntry(result?.entry)
  if (result?.ok !== true || !entry) {
    throw new Error('Could not update stash entry')
  }
  return { ok: true, entry, entries: parseEntries(result.entries) }
}

export async function takeMobilePromptStashEntry(
  client: MobilePromptStashRpcSender,
  args: { worktreeId: string; entryId: string }
): Promise<{
  readonly entry: PromptStashEntry | null
  readonly entries: readonly PromptStashEntry[]
}> {
  const result = unwrapRecordOrThrow(
    await client.sendRequest(
      'promptStash.take',
      { worktree: args.worktreeId, entryId: args.entryId },
      { failWhenDisconnected: true }
    )
  )
  return {
    entry: result?.entry ? parsePromptStashEntry(result.entry) : null,
    entries: parseEntries(result?.entries)
  }
}

export async function deleteMobilePromptStashEntry(
  client: MobilePromptStashRpcSender,
  args: { worktreeId: string; entryId: string }
): Promise<{ readonly deleted: boolean; readonly entries: readonly PromptStashEntry[] }> {
  const result = unwrapRecordOrThrow(
    await client.sendRequest(
      'promptStash.delete',
      { worktree: args.worktreeId, entryId: args.entryId },
      { failWhenDisconnected: true }
    )
  )
  return {
    deleted: result?.deleted === true,
    entries: parseEntries(result?.entries)
  }
}

export function mergePromptStashText(currentText: string, restoredText: string): string {
  const trimmedRestored = restoredText.trimEnd()
  if (trimmedRestored.length === 0) {
    return currentText
  }
  if (currentText.trim().length === 0) {
    return trimmedRestored
  }
  return `${currentText.trimEnd()}\n\n${trimmedRestored}`
}

/** Appends a stashed prompt's text and usable images into the composer draft without sending. */
export function applyPromptStashEntryToMobileDraft(
  draftScopeKey: string,
  entry: PromptStashEntry
): {
  readonly applied: boolean
  readonly droppedImageCount: number
  readonly unavailableImageCount: number
} {
  const destination = mobileNativeChatDraftDestination(draftScopeKey)
  if (!destination.active) {
    return { applied: false, droppedImageCount: 0, unavailableImageCount: 0 }
  }
  const existingInputs = readMobileNativeChatDraftInputs(draftScopeKey)
  const existingPaths = new Set(existingInputs.images.map((image) => image.path))
  let unavailableImageCount = 0
  const usableImages = entry.draft.images.filter((image) => {
    if (!image.path || image.unavailableName) {
      unavailableImageCount += 1
      return false
    }
    return !existingPaths.has(image.path)
  })
  const availableSlots = Math.max(
    0,
    AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT - existingInputs.images.length
  )
  const acceptedImages = usableImages.slice(0, availableSlots)
  const droppedImageCount = usableImages.length - acceptedImages.length

  if (entry.draft.text.trimEnd().length > 0) {
    editMobileNativeChatDraft(draftScopeKey, (current) =>
      mergePromptStashText(current, entry.draft.text)
    )
  }
  if (acceptedImages.length > 0) {
    addMobileNativeChatDraftImages(
      destination,
      acceptedImages.map((image) => ({
        path: image.path,
        // Empty previewUri tells useMobileComposerImagePreview to read the PNG from the host.
        previewUri: ''
      }))
    )
  }
  return { applied: true, droppedImageCount, unavailableImageCount }
}

export function clearStashedMobileDraft(
  draftScopeKey: string,
  expectedText: string,
  imageIds: readonly string[]
): void {
  if (readMobileNativeChatDraftText(draftScopeKey) === expectedText) {
    editMobileNativeChatDraft(draftScopeKey, '')
  }
  if (imageIds.length > 0) {
    removeMobileNativeChatDraftImages(draftScopeKey, imageIds)
  }
}
