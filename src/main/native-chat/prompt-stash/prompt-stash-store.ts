import { randomUUID } from 'node:crypto'
import {
  MAX_NATIVE_CHAT_STASH_ENTRIES,
  normalizePromptStashExecutionHostId,
  parsePromptStashDraft,
  parsePromptStashSourceMeta,
  promptStashHostScopeKey,
  type PromptStashDraft,
  type PromptStashEntry,
  type PromptStashScopeList,
  type PromptStashSourceMeta
} from '../../../shared/native-chat/prompt-stash/prompt-stash-types'
import {
  cleanupUnreferencedPromptStashImages,
  loadPromptStashFile,
  mergeImportedPromptStashScopes,
  resolvePromptStashFilePath,
  savePromptStashFile,
  type StoredPromptStashScope
} from './prompt-stash-disk'

let storeFileOverride: string | null = null
let loaded = false
let scopes = new Map<string, StoredPromptStashScope>()
let writeChain: Promise<unknown> = Promise.resolve()

function enqueue<T>(work: () => Promise<T>): Promise<T> {
  const next = writeChain.then(work)
  writeChain = next.then(
    () => undefined,
    () => undefined
  )
  return next
}

async function ensureLoaded(): Promise<void> {
  if (loaded) {
    return
  }
  scopes = await loadPromptStashFile(resolvePromptStashFilePath(storeFileOverride))
  loaded = true
}

async function persist(): Promise<void> {
  await savePromptStashFile(resolvePromptStashFilePath(storeFileOverride), scopes)
}

export async function listPromptStash(
  workspaceId: string,
  executionHostId?: string | null
): Promise<PromptStashEntry[]> {
  return enqueue(async () => {
    await ensureLoaded()
    return [...(scopes.get(promptStashHostScopeKey(workspaceId, executionHostId))?.entries ?? [])]
  })
}

export async function listAllPromptStashes(): Promise<PromptStashScopeList[]> {
  return enqueue(async () => {
    await ensureLoaded()
    return [...scopes.values()].map((scope) => ({
      workspaceId: scope.workspaceId,
      executionHostId: scope.executionHostId,
      entries: [...scope.entries]
    }))
  })
}

export type HostCreatePromptStashResult =
  | {
      readonly ok: true
      readonly entry: PromptStashEntry
      readonly entries: readonly PromptStashEntry[]
    }
  | { readonly ok: false; readonly reason: 'full' }

export async function createPromptStashEntry(args: {
  workspaceId: string
  executionHostId?: string | null
  id?: string
  createdAt?: number
  draft: PromptStashDraft
  droppedAttachmentNames?: readonly string[]
  source?: PromptStashSourceMeta
}): Promise<HostCreatePromptStashResult> {
  return enqueue(async () => {
    await ensureLoaded()
    const executionHostId = normalizePromptStashExecutionHostId(args.executionHostId)
    const key = promptStashHostScopeKey(args.workspaceId, executionHostId)
    const existing = scopes.get(key) ?? {
      workspaceId: args.workspaceId,
      executionHostId,
      entries: []
    }
    const id = args.id?.trim() || randomUUID()
    const duplicate = existing.entries.find((entry) => entry.id === id)
    if (duplicate) {
      return { ok: true, entry: duplicate, entries: [...existing.entries] }
    }
    if (existing.entries.length >= MAX_NATIVE_CHAT_STASH_ENTRIES) {
      return { ok: false, reason: 'full' }
    }
    const parsedDraft = parsePromptStashDraft(args.draft) ?? { text: '', images: [] }
    const parsedSource = parsePromptStashSourceMeta(args.source)
    const entry: PromptStashEntry = {
      id,
      createdAt:
        typeof args.createdAt === 'number' && Number.isFinite(args.createdAt)
          ? args.createdAt
          : Date.now(),
      draft: parsedDraft,
      ...(args.droppedAttachmentNames?.length
        ? { droppedAttachmentNames: [...args.droppedAttachmentNames] }
        : {}),
      ...(parsedSource ? { source: parsedSource } : {})
    }
    const nextEntries = [entry, ...existing.entries]
    scopes.set(key, { ...existing, entries: nextEntries })
    await persist()
    return { ok: true, entry, entries: [...nextEntries] }
  })
}

export type HostUpdatePromptStashResult =
  | {
      readonly ok: true
      readonly entry: PromptStashEntry
      readonly entries: readonly PromptStashEntry[]
    }
  | { readonly ok: false; readonly reason: 'not_found' }

export async function updatePromptStashEntry(args: {
  workspaceId: string
  executionHostId?: string | null
  entryId: string
  draft: PromptStashDraft
  droppedAttachmentNames?: readonly string[]
}): Promise<HostUpdatePromptStashResult> {
  return enqueue(async () => {
    await ensureLoaded()
    const key = promptStashHostScopeKey(args.workspaceId, args.executionHostId)
    const scope = scopes.get(key)
    if (!scope) {
      return { ok: false, reason: 'not_found' }
    }
    const index = scope.entries.findIndex((entry) => entry.id === args.entryId)
    if (index === -1) {
      return { ok: false, reason: 'not_found' }
    }
    const previous = scope.entries[index]!
    const parsedDraft = parsePromptStashDraft(args.draft) ?? { text: '', images: [] }
    const dropped =
      args.droppedAttachmentNames !== undefined
        ? args.droppedAttachmentNames
        : previous.droppedAttachmentNames
    const updated: PromptStashEntry = {
      id: previous.id,
      createdAt: previous.createdAt,
      updatedAt: Date.now(),
      draft: parsedDraft,
      ...(dropped && dropped.length > 0 ? { droppedAttachmentNames: [...dropped] } : {}),
      ...(previous.source ? { source: previous.source } : {})
    }
    const nextEntries = [...scope.entries]
    nextEntries[index] = updated
    scopes.set(key, { ...scope, entries: nextEntries })
    await persist()
    const keptPaths = new Set(parsedDraft.images.map((image) => image.path))
    const removedImages = previous.draft.images
      .map((image) => image.path)
      .filter((filePath) => filePath && !keptPaths.has(filePath))
    void cleanupUnreferencedPromptStashImages(removedImages, scopes)
    return { ok: true, entry: updated, entries: [...nextEntries] }
  })
}

async function removeEntryFromScope(args: {
  workspaceId: string
  executionHostId?: string | null
  entryId: string
  cleanupImages: boolean
}): Promise<{
  readonly entry: PromptStashEntry | null
  readonly entries: readonly PromptStashEntry[]
}> {
  await ensureLoaded()
  const key = promptStashHostScopeKey(args.workspaceId, args.executionHostId)
  const scope = scopes.get(key)
  if (!scope) {
    return { entry: null, entries: [] }
  }
  const entry = scope.entries.find((candidate) => candidate.id === args.entryId) ?? null
  if (!entry) {
    return { entry: null, entries: [...scope.entries] }
  }
  const nextEntries = scope.entries.filter((candidate) => candidate.id !== args.entryId)
  if (nextEntries.length === 0) {
    scopes.delete(key)
  } else {
    scopes.set(key, { ...scope, entries: nextEntries })
  }
  await persist()
  if (args.cleanupImages) {
    void cleanupUnreferencedPromptStashImages(
      entry.draft.images.map((image) => image.path),
      scopes
    )
  }
  return { entry, entries: [...nextEntries] }
}

export async function takePromptStashEntry(args: {
  workspaceId: string
  executionHostId?: string | null
  entryId: string
}): Promise<{
  readonly entry: PromptStashEntry | null
  readonly entries: readonly PromptStashEntry[]
}> {
  return enqueue(() => removeEntryFromScope({ ...args, cleanupImages: false }))
}

export async function deletePromptStashEntry(args: {
  workspaceId: string
  executionHostId?: string | null
  entryId: string
}): Promise<{ readonly deleted: boolean; readonly entries: readonly PromptStashEntry[] }> {
  return enqueue(async () => {
    const result = await removeEntryFromScope({ ...args, cleanupImages: true })
    return { deleted: result.entry !== null, entries: result.entries }
  })
}

export async function deletePromptStashScope(args: {
  workspaceId: string
  executionHostId?: string | null
}): Promise<{ readonly deleted: number }> {
  return enqueue(async () => {
    await ensureLoaded()
    const removedImages: string[] = []
    const toDelete: string[] = []
    let deleted = 0
    for (const [key, scope] of scopes.entries()) {
      if (
        scope.workspaceId === args.workspaceId &&
        (args.executionHostId === undefined ||
          args.executionHostId === null ||
          scope.executionHostId === normalizePromptStashExecutionHostId(args.executionHostId))
      ) {
        deleted += scope.entries.length
        for (const entry of scope.entries) {
          for (const image of entry.draft.images) {
            if (image.path) {
              removedImages.push(image.path)
            }
          }
        }
        toDelete.push(key)
      }
    }
    for (const key of toDelete) {
      scopes.delete(key)
    }
    if (deleted > 0) {
      await persist()
      void cleanupUnreferencedPromptStashImages(removedImages, scopes)
    }
    return { deleted }
  })
}

export async function importPromptStashScopes(
  incoming: readonly {
    readonly workspaceId: string
    readonly executionHostId?: string
    readonly entries: readonly PromptStashEntry[]
  }[]
): Promise<{ readonly imported: number }> {
  return enqueue(async () => {
    await ensureLoaded()
    const imported = mergeImportedPromptStashScopes(scopes, incoming)
    if (imported > 0) {
      await persist()
    }
    return { imported }
  })
}

export function setPromptStashStorePathForTests(filePath: string | null): void {
  storeFileOverride = filePath
  loaded = false
  scopes = new Map()
  writeChain = Promise.resolve()
}
