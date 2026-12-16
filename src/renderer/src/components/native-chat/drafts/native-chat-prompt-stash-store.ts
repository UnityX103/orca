// The prompt stash: archived drafts per workspace, newest first, written before the composer clears.

import {
  MAX_NATIVE_CHAT_STASH_ENTRIES,
  nativeChatStashScopeKey,
  nativeChatStashScopeOfKey,
  nativeChatStashStorage,
  parseStoredNativeChatStashList,
  type NativeChatStashScope,
  type StoredNativeChatStashDraft,
  type StoredNativeChatStashEntry
} from './native-chat-prompt-stash-storage'
import {
  fitStashDraft,
  type StashAttachmentMeasure
} from './native-chat-prompt-stash-attachment-fit'
import {
  createHostPromptStashEntry,
  deleteHostPromptStashEntry,
  deleteHostPromptStashScope,
  listHostPromptStashScope,
  takeHostPromptStashEntry,
  updateHostPromptStashEntry
} from './native-chat-prompt-stash-host-sync'
import {
  NO_STASH_ENTRIES,
  clearNativeChatPromptStashForTests,
  countNativeChatStashEntriesOwnedBy,
  enqueueStashScope,
  hydrateNativeChatPromptStash,
  isNativeChatPromptStashHydrated,
  isNativeChatPromptStashLoadFailed,
  isNativeChatStashRefused,
  notifyStashScope,
  readNativeChatStashEntries,
  refusedStashScopes,
  removedStashScopes,
  stashQueues,
  stashRecordOf,
  stashRecords,
  subscribeToAnyNativeChatStash,
  subscribeToNativeChatStash,
  writeStashList
} from './native-chat-prompt-stash-store-state'

export {
  NO_STASH_ENTRIES,
  clearNativeChatPromptStashForTests,
  countNativeChatStashEntriesOwnedBy,
  fitStashDraft,
  hydrateNativeChatPromptStash,
  isNativeChatPromptStashHydrated,
  isNativeChatPromptStashLoadFailed,
  isNativeChatStashRefused,
  readNativeChatStashEntries,
  subscribeToAnyNativeChatStash,
  subscribeToNativeChatStash,
  type StashAttachmentMeasure
}

export type StashDraftFailure = 'full' | 'refused' | 'unavailable' | 'removed'
export type StashDraftResult = { ok: true } | { ok: false; reason: StashDraftFailure }

/** Archive a draft; only a committed write lets the caller clear the composer. */
export async function stashNativeChatDraft(
  scope: NativeChatStashScope,
  draft: StoredNativeChatStashDraft,
  createdAt = Date.now(),
  id: string,
  measure: StashAttachmentMeasure = async () => 0
): Promise<StashDraftResult> {
  const { draft: fitted, droppedAttachmentNames } = await fitStashDraft(draft, measure)
  const result = await enqueueStashScope(
    nativeChatStashScopeKey(scope),
    async (): Promise<StashDraftResult> => {
      const record = stashRecordOf(scope)
      if (record.entries.length >= MAX_NATIVE_CHAT_STASH_ENTRIES) {
        return { ok: false, reason: 'full' }
      }
      const entry: StoredNativeChatStashEntry = {
        id,
        createdAt,
        draft: fitted,
        ...(droppedAttachmentNames.length ? { droppedAttachmentNames } : {})
      }
      const hostResult = await createHostPromptStashEntry(scope, entry)
      if (hostResult && !hostResult.ok) {
        return { ok: false, reason: hostResult.reason }
      }
      const next = hostResult?.ok ? hostResult.entries : [entry, ...record.entries]
      try {
        await writeStashList(scope, next)
      } catch {
        if (!hostResult?.ok) {
          return { ok: false, reason: 'refused' }
        }
      }
      record.entries = next
      notifyStashScope(nativeChatStashScopeKey(scope))
      return { ok: true }
    }
  )
  return 'blocked' in result ? { ok: false, reason: result.blocked } : result.value
}

export async function updateNativeChatStashEntry(
  scope: NativeChatStashScope,
  entryId: string,
  draft: StoredNativeChatStashDraft,
  measure: StashAttachmentMeasure = async () => 0
): Promise<boolean> {
  const { draft: fitted, droppedAttachmentNames } = await fitStashDraft(draft, measure)
  const result = await enqueueStashScope(nativeChatStashScopeKey(scope), async () => {
    const record = stashRecordOf(scope)
    const index = record.entries.findIndex((candidate) => candidate.id === entryId)
    if (index === -1) {
      return false
    }
    const previous = record.entries[index]!
    const hostEntries = await updateHostPromptStashEntry(
      scope,
      entryId,
      fitted,
      droppedAttachmentNames
    )
    const nextEntry: StoredNativeChatStashEntry = {
      ...previous,
      updatedAt: Date.now(),
      draft: fitted,
      ...(droppedAttachmentNames.length ? { droppedAttachmentNames } : {})
    }
    const next =
      hostEntries ?? record.entries.map((item) => (item.id === entryId ? nextEntry : item))
    try {
      await writeStashList(scope, next)
    } catch {
      if (!hostEntries) {
        return false
      }
    }
    record.entries = next
    notifyStashScope(nativeChatStashScopeKey(scope))
    return true
  })
  return 'blocked' in result ? false : result.value
}

/** Remove the entry first; the caller merges the returned draft into whatever the composer holds. */
export async function takeNativeChatStashEntry(
  scope: NativeChatStashScope,
  entryId: string
): Promise<StoredNativeChatStashEntry | null> {
  const result = await enqueueStashScope(nativeChatStashScopeKey(scope), async () => {
    const record = stashRecordOf(scope)
    const hostResult = await takeHostPromptStashEntry(scope, entryId)
    const entry = hostResult?.entry ?? record.entries.find((candidate) => candidate.id === entryId)
    if (!entry) {
      return null
    }
    const next =
      hostResult?.entries ?? record.entries.filter((candidate) => candidate.id !== entryId)
    try {
      await writeStashList(scope, next)
    } catch {
      if (!hostResult) {
        return null
      }
    }
    record.entries = next
    notifyStashScope(nativeChatStashScopeKey(scope))
    return entry
  })
  return 'blocked' in result ? null : result.value
}

export async function deleteNativeChatStashEntry(
  scope: NativeChatStashScope,
  entryId: string
): Promise<boolean> {
  const result = await enqueueStashScope(nativeChatStashScopeKey(scope), async () => {
    const record = stashRecordOf(scope)
    const existed = record.entries.some((candidate) => candidate.id === entryId)
    const hostEntries = await deleteHostPromptStashEntry(scope, entryId)
    if (!existed && !hostEntries) {
      return false
    }
    const next = hostEntries ?? record.entries.filter((candidate) => candidate.id !== entryId)
    try {
      await writeStashList(scope, next)
    } catch {
      if (!hostEntries) {
        return false
      }
    }
    record.entries = next
    notifyStashScope(nativeChatStashScopeKey(scope))
    return true
  })
  return 'blocked' in result ? false : result.value
}

export async function syncNativeChatStashScopeFromHost(scope: NativeChatStashScope): Promise<void> {
  const key = nativeChatStashScopeKey(scope)
  if (removedStashScopes.has(key)) {
    return
  }
  const hostEntries = await listHostPromptStashScope(scope)
  if (hostEntries === null || removedStashScopes.has(key)) {
    return
  }
  const record = stashRecordOf(scope)
  record.entries = hostEntries
  await writeStashList(scope, hostEntries).catch(() => undefined)
  notifyStashScope(key)
}

function ownedByMatches(
  scope: { workspaceId: string; executionHostId?: NativeChatStashScope['executionHostId'] },
  value: { workspaceId: string; executionHostId: string }
): boolean {
  return (
    value.workspaceId === scope.workspaceId &&
    (scope.executionHostId === undefined || value.executionHostId === scope.executionHostId)
  )
}

/** Tombstone a workspace's scope keys synchronously when its removal begins (idempotent). */
export async function tombstoneNativeChatStashesOwnedBy(scope: {
  workspaceId: string
  executionHostId?: NativeChatStashScope['executionHostId']
}): Promise<void> {
  if (scope.executionHostId) {
    removedStashScopes.add(
      nativeChatStashScopeKey({ ...scope, executionHostId: scope.executionHostId })
    )
  }
  for (const [key, record] of stashRecords) {
    if (ownedByMatches(scope, record)) {
      removedStashScopes.add(key)
    }
  }
  for (const key of stashQueues.keys()) {
    const queued = nativeChatStashScopeOfKey(key)
    if (queued && ownedByMatches(scope, queued)) {
      removedStashScopes.add(key)
    }
  }
}

/** Clear a removed workspace's stash; tombstones every key before any await, then sweeps storage. */
export async function deleteNativeChatStashesOwnedBy(scope: {
  workspaceId: string
  executionHostId?: NativeChatStashScope['executionHostId']
}): Promise<void> {
  await tombstoneNativeChatStashesOwnedBy(scope)
  void deleteHostPromptStashScope(scope)
  const removable = new Set<string>()
  for (const [key, record] of stashRecords) {
    if (ownedByMatches(scope, record)) {
      removable.add(key)
    }
  }
  const loaded = await nativeChatStashStorage()
    .loadAll()
    .catch(() => new Map<string, unknown>())
  for (const [key, value] of loaded) {
    const parsed = parseStoredNativeChatStashList(key, value)
    if (parsed && ownedByMatches(scope, parsed)) {
      removable.add(key)
    }
  }
  if (removable.size === 0) {
    return
  }
  await Promise.all([...removable].flatMap((key) => stashQueues.get(key) ?? []))
  try {
    await nativeChatStashStorage().remove([...removable])
    for (const key of removable) {
      stashRecords.delete(key)
      refusedStashScopes.delete(key)
      notifyStashScope(key)
    }
  } catch {
    // The host kept its records; the tombstone stays so the workspace's stash is not recreated now.
  }
}
