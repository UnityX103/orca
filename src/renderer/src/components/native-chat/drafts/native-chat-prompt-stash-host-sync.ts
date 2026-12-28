import type { JSONContent } from '@tiptap/react'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  parsePromptStashEntry,
  type PromptStashEntry,
  type PromptStashScopeList
} from '../../../../../shared/native-chat/prompt-stash/prompt-stash-types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type {
  NativeChatStashScope,
  StoredNativeChatStashDraft,
  StoredNativeChatStashEntry
} from './native-chat-prompt-stash-storage'

const BACKGROUND_OPTS = { background: true, suppressFeatureInteraction: true } as const

function hasHostRuntimeRpc(): boolean {
  return typeof window !== 'undefined' && typeof window.api?.runtime?.call === 'function'
}

function addressOf(scope: NativeChatStashScope) {
  const target = ipcOrRuntimeTargetForHostId(scope.executionHostId)
  if (!target) {
    return null
  }
  const parsed = parseRoutableExecutionHostId(scope.executionHostId)
  // Remote runtime hosts store their own workspaces under 'local' so desktop and mobile share one key.
  const executionHostId = parsed?.kind === 'ssh' ? scope.executionHostId : undefined
  return {
    target,
    baseParams: {
      worktree: scope.workspaceId,
      ...(executionHostId ? { executionHostId } : {})
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toJsonContent(raw: Record<string, unknown>): JSONContent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host prompt-stash JSON stores the TipTap JSONContent object verbatim.
  return raw as JSONContent
}

export function fromHostPromptStashEntry(entry: PromptStashEntry): StoredNativeChatStashEntry {
  return {
    id: entry.id,
    createdAt: entry.createdAt,
    ...(entry.updatedAt !== undefined ? { updatedAt: entry.updatedAt } : {}),
    draft: {
      text: entry.draft.text,
      ...(entry.draft.document ? { document: toJsonContent(entry.draft.document) } : {}),
      ...(entry.draft.pastedTextFiles ? { pastedTextFiles: entry.draft.pastedTextFiles } : {}),
      ...(entry.draft.pastedTextUnavailable
        ? { pastedTextUnavailable: entry.draft.pastedTextUnavailable }
        : {}),
      images: entry.draft.images
    },
    ...(entry.droppedAttachmentNames?.length
      ? { droppedAttachmentNames: entry.droppedAttachmentNames }
      : {}),
    ...(entry.source ? { source: entry.source } : {})
  }
}

function toHostDraft(draft: StoredNativeChatStashDraft) {
  return {
    text: draft.text,
    ...(draft.document ? { document: { ...draft.document } } : {}),
    ...(draft.pastedTextFiles ? { pastedTextFiles: draft.pastedTextFiles } : {}),
    ...(draft.pastedTextUnavailable ? { pastedTextUnavailable: draft.pastedTextUnavailable } : {}),
    images: [...draft.images]
  }
}

function parseEntryList(raw: unknown): StoredNativeChatStashEntry[] {
  if (!Array.isArray(raw)) {
    return []
  }
  return raw.flatMap((item) => {
    const parsed = parsePromptStashEntry(item)
    return parsed ? [fromHostPromptStashEntry(parsed)] : []
  })
}

async function callScopeRpc<T>(
  scope: NativeChatStashScope,
  method: Extract<Parameters<typeof callRuntimeRpc>[1], `promptStash.${string}`>,
  extra: Record<string, unknown> = {},
  background = false
): Promise<T | null> {
  if (!hasHostRuntimeRpc()) {
    return null
  }
  const address = addressOf(scope)
  if (!address) {
    return null
  }
  try {
    return await callRuntimeRpc<T>(
      address.target,
      method,
      { ...address.baseParams, ...extra },
      background ? BACKGROUND_OPTS : {}
    )
  } catch {
    return null
  }
}

export async function listHostPromptStashAllLocal(): Promise<PromptStashScopeList[] | null> {
  if (!hasHostRuntimeRpc()) {
    return null
  }
  try {
    const result = await callRuntimeRpc<{ scopes?: unknown }>(
      { kind: 'local' },
      'promptStash.list',
      {},
      BACKGROUND_OPTS
    )
    if (!Array.isArray(result?.scopes)) {
      return []
    }
    const scopes: PromptStashScopeList[] = []
    for (const item of result.scopes) {
      if (!isRecord(item)) {
        continue
      }
      if (typeof item.workspaceId !== 'string' || !item.workspaceId) {
        continue
      }
      scopes.push({
        workspaceId: item.workspaceId,
        executionHostId:
          typeof item.executionHostId === 'string' && item.executionHostId
            ? item.executionHostId
            : LOCAL_EXECUTION_HOST_ID,
        entries: Array.isArray(item.entries)
          ? item.entries.flatMap((entry) => parsePromptStashEntry(entry) ?? [])
          : []
      })
    }
    return scopes
  } catch {
    return null
  }
}

export async function listHostPromptStashScope(
  scope: NativeChatStashScope
): Promise<StoredNativeChatStashEntry[] | null> {
  const result = await callScopeRpc<{ entries?: unknown }>(scope, 'promptStash.list', {}, true)
  return result ? parseEntryList(result.entries) : null
}

export async function createHostPromptStashEntry(
  scope: NativeChatStashScope,
  entry: StoredNativeChatStashEntry
): Promise<
  { ok: true; entries: StoredNativeChatStashEntry[] } | { ok: false; reason: 'full' } | null
> {
  const result = await callScopeRpc<{ ok?: boolean; reason?: string; entries?: unknown }>(
    scope,
    'promptStash.create',
    {
      id: entry.id,
      createdAt: entry.createdAt,
      draft: toHostDraft(entry.draft),
      ...(entry.droppedAttachmentNames?.length
        ? { droppedAttachmentNames: [...entry.droppedAttachmentNames] }
        : {}),
      ...(entry.source ? { source: entry.source } : {})
    }
  )
  if (result?.ok === false && result.reason === 'full') {
    return { ok: false, reason: 'full' }
  }
  return result?.ok === true ? { ok: true, entries: parseEntryList(result.entries) } : null
}

export async function updateHostPromptStashEntry(
  scope: NativeChatStashScope,
  entryId: string,
  draft: StoredNativeChatStashDraft,
  droppedAttachmentNames?: readonly string[]
): Promise<StoredNativeChatStashEntry[] | null> {
  const result = await callScopeRpc<{ ok?: boolean; entries?: unknown }>(
    scope,
    'promptStash.update',
    {
      entryId,
      draft: toHostDraft(draft),
      ...(droppedAttachmentNames !== undefined
        ? { droppedAttachmentNames: [...droppedAttachmentNames] }
        : {})
    }
  )
  return result?.ok ? parseEntryList(result.entries) : null
}

export async function takeHostPromptStashEntry(
  scope: NativeChatStashScope,
  entryId: string
): Promise<{
  entry: StoredNativeChatStashEntry | null
  entries: StoredNativeChatStashEntry[]
} | null> {
  const result = await callScopeRpc<{ entry?: unknown; entries?: unknown }>(
    scope,
    'promptStash.take',
    { entryId }
  )
  if (!result) {
    return null
  }
  const parsed = result.entry ? parsePromptStashEntry(result.entry) : null
  return {
    entry: parsed ? fromHostPromptStashEntry(parsed) : null,
    entries: parseEntryList(result.entries)
  }
}

export async function deleteHostPromptStashEntry(
  scope: NativeChatStashScope,
  entryId: string
): Promise<StoredNativeChatStashEntry[] | null> {
  const result = await callScopeRpc<{ deleted?: boolean; entries?: unknown }>(
    scope,
    'promptStash.delete',
    { entryId }
  )
  return result?.deleted ? parseEntryList(result.entries) : null
}

export async function deleteHostPromptStashScope(scope: {
  workspaceId: string
  executionHostId?: ExecutionHostId
}): Promise<void> {
  if (!hasHostRuntimeRpc()) {
    return
  }
  const address = addressOf({
    workspaceId: scope.workspaceId,
    executionHostId: scope.executionHostId ?? LOCAL_EXECUTION_HOST_ID
  })
  if (!address) {
    return
  }
  await callRuntimeRpc(address.target, 'promptStash.deleteScope', address.baseParams).catch(
    () => undefined
  )
}

export async function importLegacyStashesToLocalHost(
  scopes: readonly {
    workspaceId: string
    executionHostId: ExecutionHostId
    entries: readonly StoredNativeChatStashEntry[]
  }[]
): Promise<void> {
  if (!hasHostRuntimeRpc() || scopes.length === 0) {
    return
  }
  const grouped = new Map<
    string,
    {
      target: NonNullable<ReturnType<typeof ipcOrRuntimeTargetForHostId>>
      payload: { workspaceId: string; executionHostId?: string; entries: unknown[] }[]
    }
  >()
  for (const scope of scopes) {
    if (scope.entries.length === 0) {
      continue
    }
    const address = addressOf(scope)
    if (!address) {
      continue
    }
    const key =
      address.target.kind === 'environment' ? `env:${address.target.environmentId}` : 'local'
    const bucket = grouped.get(key) ?? { target: address.target, payload: [] }
    bucket.payload.push({
      workspaceId: address.baseParams.worktree,
      ...(address.baseParams.executionHostId
        ? { executionHostId: address.baseParams.executionHostId }
        : {}),
      entries: scope.entries.map((entry) => ({
        id: entry.id,
        createdAt: entry.createdAt,
        ...(entry.updatedAt !== undefined ? { updatedAt: entry.updatedAt } : {}),
        draft: toHostDraft(entry.draft),
        ...(entry.droppedAttachmentNames?.length
          ? { droppedAttachmentNames: [...entry.droppedAttachmentNames] }
          : {}),
        ...(entry.source ? { source: entry.source } : {})
      }))
    })
    grouped.set(key, bucket)
  }
  await Promise.all(
    [...grouped.values()].map(({ target, payload }) =>
      callRuntimeRpc(target, 'promptStash.import', { scopes: payload }, BACKGROUND_OPTS).catch(
        () => undefined
      )
    )
  )
}
