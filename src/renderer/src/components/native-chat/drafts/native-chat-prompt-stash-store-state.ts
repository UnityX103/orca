import {
  nativeChatStashScopeKey,
  nativeChatStashStorage,
  parseStoredNativeChatStashList,
  type NativeChatStashScope,
  type StoredNativeChatStashEntry,
  type StoredNativeChatStashList
} from './native-chat-prompt-stash-storage'
import {
  fromHostPromptStashEntry,
  importLegacyStashesToLocalHost,
  listHostPromptStashAllLocal
} from './native-chat-prompt-stash-host-sync'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

export type StashRecord = NativeChatStashScope & { entries: StoredNativeChatStashEntry[] }

export const stashRecords = new Map<string, StashRecord>()
const listeners = new Map<string, Set<() => void>>()
const anyListeners = new Set<() => void>()
export const removedStashScopes = new Set<string>()
export const refusedStashScopes = new Set<string>()
export const stashQueues = new Map<string, Promise<unknown>>()
export const NO_STASH_ENTRIES: readonly StoredNativeChatStashEntry[] = Object.freeze([])

type LoadState = 'idle' | 'loading' | 'loaded' | 'failed'
let loadState: LoadState = 'idle'
let hydration: Promise<boolean> | null = null

export function notifyStashScope(scopeKey: string): void {
  listeners.get(scopeKey)?.forEach((listener) => listener())
  anyListeners.forEach((listener) => listener())
}

export function subscribeToAnyNativeChatStash(listener: () => void): () => void {
  anyListeners.add(listener)
  return () => {
    anyListeners.delete(listener)
  }
}

export function stashRecordOf(scope: NativeChatStashScope): StashRecord {
  const key = nativeChatStashScopeKey(scope)
  let record = stashRecords.get(key)
  if (!record) {
    record = { ...scope, entries: [] }
    stashRecords.set(key, record)
  }
  return record
}

export type QueuedStashResult<T> = { value: T } | { blocked: 'unavailable' | 'removed' }

export function enqueueStashScope<T>(
  scopeKey: string,
  action: () => Promise<T>
): Promise<QueuedStashResult<T>> {
  const previous = stashQueues.get(scopeKey) ?? Promise.resolve()
  const next = previous.then(async (): Promise<QueuedStashResult<T>> => {
    if (!(await hydrateNativeChatPromptStash())) {
      return { blocked: 'unavailable' }
    }
    if (removedStashScopes.has(scopeKey)) {
      return { blocked: 'removed' }
    }
    return { value: await action() }
  })
  stashQueues.set(
    scopeKey,
    next.catch(() => undefined)
  )
  return next
}

export function subscribeToNativeChatStash(
  scope: NativeChatStashScope,
  listener: () => void
): () => void {
  const key = nativeChatStashScopeKey(scope)
  const set = listeners.get(key) ?? new Set()
  listeners.set(key, set)
  set.add(listener)
  return () => {
    set.delete(listener)
    if (set.size === 0) {
      listeners.delete(key)
    }
  }
}

export function readNativeChatStashEntries(
  scope: NativeChatStashScope
): readonly StoredNativeChatStashEntry[] {
  return stashRecords.get(nativeChatStashScopeKey(scope))?.entries ?? NO_STASH_ENTRIES
}

export function isNativeChatStashRefused(scope: NativeChatStashScope): boolean {
  return refusedStashScopes.has(nativeChatStashScopeKey(scope))
}

export function countNativeChatStashEntriesOwnedBy(scope: {
  workspaceId: string
  executionHostId?: NativeChatStashScope['executionHostId']
}): number {
  let count = 0
  for (const record of stashRecords.values()) {
    if (
      record.workspaceId === scope.workspaceId &&
      (scope.executionHostId === undefined || record.executionHostId === scope.executionHostId)
    ) {
      count += record.entries.length
    }
  }
  return count
}

export async function writeStashList(
  scope: NativeChatStashScope,
  entries: readonly StoredNativeChatStashEntry[]
): Promise<void> {
  const key = nativeChatStashScopeKey(scope)
  const list: StoredNativeChatStashList = { ...scope, entries: [...entries] }
  try {
    await nativeChatStashStorage().write(key, list)
    refusedStashScopes.delete(key)
  } catch (error) {
    refusedStashScopes.add(key)
    notifyStashScope(key)
    throw error
  }
}

function applyLoaded(loaded: ReadonlyMap<string, unknown>): void {
  for (const [key, value] of loaded) {
    const list = parseStoredNativeChatStashList(key, value)
    if (!list) {
      continue
    }
    stashRecords.set(key, {
      workspaceId: list.workspaceId,
      executionHostId: list.executionHostId,
      entries: [...list.entries]
    })
  }
  loadState = 'loaded'
  for (const key of listeners.keys()) {
    notifyStashScope(key)
  }
}

export function hydrateNativeChatPromptStash(): Promise<boolean> {
  if (loadState === 'loaded') {
    return Promise.resolve(true)
  }
  hydration ??= nativeChatStashStorage()
    .loadAll()
    .then(async (loaded) => {
      applyLoaded(loaded)
      const legacyScopes = [...stashRecords.values()].filter((record) => record.entries.length > 0)
      if (legacyScopes.length > 0) {
        await importLegacyStashesToLocalHost(legacyScopes).catch(() => undefined)
      }
      const hostScopes = await listHostPromptStashAllLocal()
      if (hostScopes) {
        for (const hostScope of hostScopes) {
          const parsedHost = parseExecutionHostId(hostScope.executionHostId)
          const executionHostId = parsedHost?.id ?? LOCAL_EXECUTION_HOST_ID
          const key = nativeChatStashScopeKey({
            workspaceId: hostScope.workspaceId,
            executionHostId
          })
          if (removedStashScopes.has(key)) {
            continue
          }
          stashRecords.set(key, {
            workspaceId: hostScope.workspaceId,
            executionHostId,
            entries: hostScope.entries.map(fromHostPromptStashEntry)
          })
          notifyStashScope(key)
        }
      }
      return true
    })
    .catch((error: unknown) => {
      console.warn('[native-chat-stash] saved prompts could not be loaded; writes are held', error)
      loadState = 'failed'
      hydration = null
      return false
    })
  return hydration
}

export function isNativeChatPromptStashHydrated(): boolean {
  return loadState === 'loaded'
}

export function isNativeChatPromptStashLoadFailed(): boolean {
  return loadState === 'failed'
}

export function clearNativeChatPromptStashForTests(): void {
  stashRecords.clear()
  listeners.clear()
  anyListeners.clear()
  removedStashScopes.clear()
  refusedStashScopes.clear()
  stashQueues.clear()
  hydration = null
  loadState = 'idle'
}
