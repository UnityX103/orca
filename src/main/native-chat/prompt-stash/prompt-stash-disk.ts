import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  MAX_NATIVE_CHAT_STASH_ENTRIES,
  PROMPT_STASH_IMAGE_SUBFOLDER,
  normalizePromptStashExecutionHostId,
  parsePromptStashEntry,
  promptStashHostScopeKey,
  type PromptStashEntry
} from '../../../shared/native-chat/prompt-stash/prompt-stash-types'
import {
  isInsideNativeChatPasteFolder,
  nativeChatPasteFolder
} from '../paste-files/native-chat-paste-files'

const STORE_FILENAME = 'native-chat-prompt-stash.json'
const STORE_VERSION = 1

export type StoredPromptStashScope = {
  workspaceId: string
  executionHostId: string
  entries: PromptStashEntry[]
}

export function resolvePromptStashFilePath(override: string | null): string {
  return override ?? path.join(getAppEnvironment().getPath('userData'), STORE_FILENAME)
}

function promptStashImageFolder(): string {
  return path.join(nativeChatPasteFolder(), PROMPT_STASH_IMAGE_SUBFOLDER)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isEnoentError(error: unknown): boolean {
  return isRecord(error) && error.code === 'ENOENT'
}

export async function loadPromptStashFile(
  filePath: string
): Promise<Map<string, StoredPromptStashScope>> {
  const scopes = new Map<string, StoredPromptStashScope>()
  try {
    const raw = await fs.readFile(filePath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || !isRecord(parsed.scopes)) {
      return scopes
    }
    for (const value of Object.values(parsed.scopes)) {
      if (!isRecord(value)) {
        continue
      }
      if (
        typeof value.workspaceId !== 'string' ||
        !value.workspaceId ||
        !Array.isArray(value.entries)
      ) {
        continue
      }
      const executionHostId = normalizePromptStashExecutionHostId(
        typeof value.executionHostId === 'string' ? value.executionHostId : undefined
      )
      const entries = value.entries
        .flatMap((entry) => parsePromptStashEntry(entry) ?? [])
        .slice(0, MAX_NATIVE_CHAT_STASH_ENTRIES)
      if (entries.length === 0) {
        continue
      }
      const key = promptStashHostScopeKey(value.workspaceId, executionHostId)
      scopes.set(key, { workspaceId: value.workspaceId, executionHostId, entries })
    }
  } catch (error) {
    if (!isEnoentError(error)) {
      console.warn('[prompt-stash] failed to load host stash store, starting empty', error)
    }
  }
  return scopes
}

export async function savePromptStashFile(
  filePath: string,
  scopes: ReadonlyMap<string, StoredPromptStashScope>
): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const payload = {
    version: STORE_VERSION,
    scopes: Object.fromEntries(scopes.entries())
  }
  const tmpPath = `${filePath}.${randomUUID()}.tmp`
  await fs.writeFile(tmpPath, JSON.stringify(payload), 'utf8')
  await fs.rename(tmpPath, filePath)
}

export async function cleanupUnreferencedPromptStashImages(
  candidatePaths: readonly string[],
  scopes: ReadonlyMap<string, StoredPromptStashScope>
): Promise<void> {
  if (candidatePaths.length === 0) {
    return
  }
  const stashFolder = path.resolve(promptStashImageFolder())
  let realStashFolder = stashFolder
  try {
    realStashFolder = await fs.realpath(stashFolder)
  } catch {
    return
  }
  const referenced = new Set<string>()
  for (const scope of scopes.values()) {
    for (const entry of scope.entries) {
      for (const image of entry.draft.images) {
        if (image.path) {
          referenced.add(path.resolve(image.path))
        }
      }
    }
  }
  for (const candidate of candidatePaths) {
    if (!candidate || !path.isAbsolute(candidate)) {
      continue
    }
    const resolved = path.resolve(candidate)
    if (referenced.has(resolved)) {
      continue
    }
    if (
      !isInsideNativeChatPasteFolder(stashFolder, resolved) &&
      !isInsideNativeChatPasteFolder(realStashFolder, resolved)
    ) {
      continue
    }
    try {
      const real = await fs.realpath(resolved)
      if (!isInsideNativeChatPasteFolder(realStashFolder, real)) {
        continue
      }
      await fs.unlink(real)
      const parent = path.dirname(real)
      if (parent !== realStashFolder && isInsideNativeChatPasteFolder(realStashFolder, parent)) {
        await fs.rmdir(parent).catch(() => undefined)
      }
    } catch {
      // Ignore already-deleted or unreadable files.
    }
  }
}

export function mergeImportedPromptStashScopes(
  scopes: Map<string, StoredPromptStashScope>,
  incoming: readonly {
    readonly workspaceId: string
    readonly executionHostId?: string
    readonly entries: readonly PromptStashEntry[]
  }[]
): number {
  let imported = 0
  for (const scope of incoming) {
    if (!scope.workspaceId || scope.entries.length === 0) {
      continue
    }
    const executionHostId = normalizePromptStashExecutionHostId(scope.executionHostId)
    const key = promptStashHostScopeKey(scope.workspaceId, executionHostId)
    const existing = scopes.get(key) ?? {
      workspaceId: scope.workspaceId,
      executionHostId,
      entries: []
    }
    const existingIds = new Set(existing.entries.map((entry) => entry.id))
    const added: PromptStashEntry[] = []
    for (const candidate of scope.entries) {
      const parsed = parsePromptStashEntry(candidate)
      if (!parsed || existingIds.has(parsed.id)) {
        continue
      }
      if (existing.entries.length + added.length >= MAX_NATIVE_CHAT_STASH_ENTRIES) {
        break
      }
      existingIds.add(parsed.id)
      added.push(parsed)
    }
    if (added.length > 0) {
      const merged = [...existing.entries, ...added]
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, MAX_NATIVE_CHAT_STASH_ENTRIES)
      scopes.set(key, { ...existing, entries: merged })
      imported += added.length
    }
  }
  return imported
}
