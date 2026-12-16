export const MAX_NATIVE_CHAT_STASH_ENTRIES = 100
export const MAX_NATIVE_CHAT_STASH_ENTRY_ATTACHMENT_CHARS = 2_700_000
export const MAX_PROMPT_STASH_TEXT_CHARS = 200_000
export const PROMPT_STASH_IMAGE_SUBFOLDER = 'prompt-stash'

export type PromptStashImage = {
  readonly id: string
  readonly path: string
  readonly connectionId?: string
  readonly unavailableName?: string
}

export type PromptStashSourceMeta = {
  readonly kind: 'composer' | 'video-notes'
  readonly mediaPath?: string
  readonly mediaName?: string
  readonly noteCount?: number
}

export type PromptStashDraft = {
  readonly text: string
  readonly document?: Record<string, unknown>
  readonly pastedTextFiles?: Readonly<Record<string, string>>
  readonly pastedTextUnavailable?: Readonly<Record<string, string>>
  readonly images: readonly PromptStashImage[]
}

export type PromptStashEntry = {
  readonly id: string
  readonly createdAt: number
  readonly updatedAt?: number
  readonly draft: PromptStashDraft
  readonly droppedAttachmentNames?: readonly string[]
  readonly source?: PromptStashSourceMeta
}

export type PromptStashScopeList = {
  readonly workspaceId: string
  readonly executionHostId: string
  readonly entries: readonly PromptStashEntry[]
}

export function normalizePromptStashExecutionHostId(executionHostId?: string | null): string {
  const trimmed = executionHostId?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : 'local'
}

export function promptStashHostScopeKey(
  workspaceId: string,
  executionHostId?: string | null
): string {
  return `${normalizePromptStashExecutionHostId(executionHostId)}\n${workspaceId}`
}

export function stripPromptStashWorktreeSelector(worktree: string): string {
  const trimmed = worktree.trim()
  return trimmed.startsWith('id:') ? trimmed.slice(3).trim() : trimmed
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parsePromptStashImage(value: unknown): PromptStashImage | null {
  if (!isRecord(value)) {
    return null
  }
  const { id, path, connectionId, unavailableName } = value
  if (typeof id !== 'string' || id.length === 0) {
    return null
  }
  if (typeof unavailableName === 'string' && unavailableName.length > 0) {
    return { id, path: '', unavailableName }
  }
  if (typeof path !== 'string' || path.length === 0) {
    return null
  }
  return { id, path, ...(typeof connectionId === 'string' && connectionId ? { connectionId } : {}) }
}

export function parsePromptStashSourceMeta(value: unknown): PromptStashSourceMeta | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  if (value.kind !== 'composer' && value.kind !== 'video-notes') {
    return undefined
  }
  return {
    kind: value.kind,
    ...(typeof value.mediaPath === 'string' && value.mediaPath
      ? { mediaPath: value.mediaPath }
      : {}),
    ...(typeof value.mediaName === 'string' && value.mediaName
      ? { mediaName: value.mediaName }
      : {}),
    ...(typeof value.noteCount === 'number' &&
    Number.isFinite(value.noteCount) &&
    value.noteCount >= 0
      ? { noteCount: Math.floor(value.noteCount) }
      : {})
  }
}

export function parsePromptStashDraft(value: unknown): PromptStashDraft | null {
  if (!isRecord(value)) {
    return null
  }
  const { text, images, document, pastedTextFiles, pastedTextUnavailable } = value
  if (typeof text !== 'string' || !Array.isArray(images)) {
    return null
  }
  const pasted = isRecord(pastedTextFiles)
    ? Object.fromEntries(
        Object.entries(pastedTextFiles).flatMap(([key, filePath]): [string, string][] =>
          typeof filePath === 'string' && filePath.length > 0 ? [[key, filePath]] : []
        )
      )
    : undefined
  const unavailablePastes = isRecord(pastedTextUnavailable)
    ? Object.fromEntries(
        Object.entries(pastedTextUnavailable).flatMap(([key, name]): [string, string][] =>
          typeof name === 'string' && name.length > 0 && !pasted?.[key] ? [[key, name]] : []
        )
      )
    : undefined
  return {
    text: text.slice(0, MAX_PROMPT_STASH_TEXT_CHARS),
    ...(isRecord(document) && document.type === 'doc' ? { document } : {}),
    ...(pasted && Object.keys(pasted).length > 0 ? { pastedTextFiles: pasted } : {}),
    ...(unavailablePastes && Object.keys(unavailablePastes).length > 0
      ? { pastedTextUnavailable: unavailablePastes }
      : {}),
    images: images.flatMap((image) => parsePromptStashImage(image) ?? [])
  }
}

export function parsePromptStashEntry(value: unknown): PromptStashEntry | null {
  if (!isRecord(value)) {
    return null
  }
  const { id, createdAt, updatedAt, draft, droppedAttachmentNames, source } = value
  if (typeof id !== 'string' || id.length === 0 || typeof createdAt !== 'number') {
    return null
  }
  const parsedDraft = parsePromptStashDraft(draft)
  if (!parsedDraft) {
    return null
  }
  const parsedSource = parsePromptStashSourceMeta(source)
  return {
    id,
    createdAt,
    ...(typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? { updatedAt } : {}),
    draft: parsedDraft,
    ...(Array.isArray(droppedAttachmentNames)
      ? {
          droppedAttachmentNames: droppedAttachmentNames.filter(
            (name): name is string => typeof name === 'string' && name.length > 0
          )
        }
      : {}),
    ...(parsedSource ? { source: parsedSource } : {})
  }
}
