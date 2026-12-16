import { createNonSecureContextUuid } from '../../../../../src/shared/identifiers/non-secure-context-uuid'
import {
  parsePromptStashEntry,
  type PromptStashDraft,
  type PromptStashEntry,
  type PromptStashSourceMeta
} from '../../../../../src/shared/native-chat/prompt-stash/prompt-stash-types'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'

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
