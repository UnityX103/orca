import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { Translate } from '../../i18n/mobile-i18n'

export type MobileFilePreviewParamValue = string | string[] | undefined

export type MobileFilePreviewRouteParams = {
  hostId: string
  executionHost?: ExecutionHostId
  worktreeId: string
  relativePath?: string
  source?: 'worktree' | 'terminalArtifact' | 'chatAttachment'
  absolutePath?: string
  grantId?: string
  terminal?: string
  pathText?: string
  cwd?: string
  nativeChatTab?: string
  nativeChatSession?: string
  readOnly?: '1'
  confined?: '1'
  line?: string
  column?: string
  anchor?: string
  name?: string
  worktreeName?: string
  videoChapters?: string
  mediaSiblings?: string
}

export type MobileFilePreviewRouteState =
  | { ok: true; params: MobileFilePreviewRouteParams }
  | { ok: false; message: string }

export type MobileFilePreviewHref = {
  pathname: '/h/[hostId]/files/preview/[worktreeId]'
  params: MobileFilePreviewRouteParams
}

type RawPreviewRouteParams = {
  hostId?: MobileFilePreviewParamValue
  worktreeId?: MobileFilePreviewParamValue
  relativePath?: MobileFilePreviewParamValue
  source?: MobileFilePreviewParamValue
  absolutePath?: MobileFilePreviewParamValue
  grantId?: MobileFilePreviewParamValue
  terminal?: MobileFilePreviewParamValue
  pathText?: MobileFilePreviewParamValue
  cwd?: MobileFilePreviewParamValue
  nativeChatTab?: MobileFilePreviewParamValue
  nativeChatSession?: MobileFilePreviewParamValue
  readOnly?: MobileFilePreviewParamValue
  confined?: MobileFilePreviewParamValue
  line?: MobileFilePreviewParamValue
  column?: MobileFilePreviewParamValue
  anchor?: MobileFilePreviewParamValue
  name?: MobileFilePreviewParamValue
  worktreeName?: MobileFilePreviewParamValue
  videoChapters?: MobileFilePreviewParamValue
  mediaSiblings?: MobileFilePreviewParamValue
}

function singleParam(value: MobileFilePreviewParamValue): string | null {
  return typeof value === 'string' ? value : null
}

function optionalSingleParam(value: MobileFilePreviewParamValue): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export function normalizeMobileFilePreviewRouteParams(
  params: RawPreviewRouteParams,
  t: Translate
): MobileFilePreviewRouteState {
  const hostId = singleParam(params.hostId)
  const worktreeId = singleParam(params.worktreeId)
  const relativePath = singleParam(params.relativePath)
  const source = singleParam(params.source)
  const absolutePath = singleParam(params.absolutePath)
  const videoChapters = optionalSingleParam(params.videoChapters)
  const grantId = singleParam(params.grantId)
  if (!hostId || !worktreeId) {
    return {
      ok: false,
      message: 'Unable to load preview'
    }
  }
  if (source === 'chatAttachment') {
    return absolutePath
      ? {
          ok: true,
          params: {
            hostId,
            worktreeId,
            source,
            absolutePath,
            videoChapters,
            ...(singleParam(params.confined) === '1' ? { confined: '1' as const } : {}),
            name: optionalSingleParam(params.name),
            mediaSiblings: optionalSingleParam(params.mediaSiblings)
          }
        }
      : {
          ok: false,
          message: t('files.filePreviewScreen.loadFailed', 'Unable to load preview')
        }
  }
  if (source === 'terminalArtifact') {
    if (!absolutePath || !grantId) {
      return {
        ok: false,
        message: 'Unable to load preview'
      }
    }
    return {
      ok: true,
      params: {
        hostId,
        worktreeId,
        source,
        absolutePath,
        grantId,
        videoChapters,
        terminal: optionalSingleParam(params.terminal),
        pathText: optionalSingleParam(params.pathText),
        cwd: optionalSingleParam(params.cwd),
        nativeChatTab: optionalSingleParam(params.nativeChatTab),
        nativeChatSession: optionalSingleParam(params.nativeChatSession),
        readOnly: singleParam(params.readOnly) === '1' ? '1' : undefined,
        line: optionalSingleParam(params.line),
        column: optionalSingleParam(params.column),
        anchor: optionalSingleParam(params.anchor),
        name: optionalSingleParam(params.name),
        worktreeName: optionalSingleParam(params.worktreeName)
      }
    }
  }
  if (!relativePath) {
    return {
      ok: false,
      message: 'Unable to load preview'
    }
  }
  return {
    ok: true,
    params: {
      hostId,
      worktreeId,
      relativePath,
      source: 'worktree',
      videoChapters,
      ...(singleParam(params.confined) === '1' ? { confined: '1' as const } : {}),
      line: optionalSingleParam(params.line),
      column: optionalSingleParam(params.column),
      anchor: optionalSingleParam(params.anchor),
      name: optionalSingleParam(params.name),
      worktreeName: optionalSingleParam(params.worktreeName)
    }
  }
}

// Bridge params are strings; omit absent values so URLSearchParams preserves the native screen’s missing-versus-empty semantics.
export function mobileFilePreviewShellParams(
  params: MobileFilePreviewRouteParams
): Record<string, string> {
  const { hostId: _hostId, worktreeId: _worktreeId, ...rest } = params
  return Object.fromEntries(
    Object.entries(rest).flatMap(([key, value]) => (value === undefined ? [] : [[key, value]]))
  )
}

export function createMobileFilePreviewHref(
  params: MobileFilePreviewRouteParams
): MobileFilePreviewHref {
  return {
    pathname: '/h/[hostId]/files/preview/[worktreeId]',
    params
  }
}

export function displayNameFromPreviewPath(relativePath: string): string {
  return relativePath.split(/[\\/]/).findLast(Boolean) ?? relativePath
}

const MAX_MEDIA_SIBLINGS_ITEMS = 30
const MAX_MEDIA_SIBLINGS_PARAM_LENGTH = 4096

export function encodeMobileMediaSiblingsParam(paths: readonly string[]): string | undefined {
  const unique: string[] = []
  const seen = new Set<string>()
  for (const path of paths) {
    if (path && !seen.has(path)) {
      seen.add(path)
      unique.push(path)
      if (unique.length >= MAX_MEDIA_SIBLINGS_ITEMS) {
        break
      }
    }
  }
  if (unique.length < 2) {
    return undefined
  }
  const encoded = JSON.stringify(unique)
  return encoded.length <= MAX_MEDIA_SIBLINGS_PARAM_LENGTH ? encoded : undefined
}

export function parseMobileMediaSiblingsParam(raw: string | undefined): string[] {
  if (!raw || raw.length > MAX_MEDIA_SIBLINGS_PARAM_LENGTH) {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    const result: string[] = []
    const seen = new Set<string>()
    for (const entry of parsed) {
      if (typeof entry === 'string' && entry.length > 0 && !seen.has(entry)) {
        seen.add(entry)
        result.push(entry)
        if (result.length >= MAX_MEDIA_SIBLINGS_ITEMS) {
          break
        }
      }
    }
    return result
  } catch {
    return []
  }
}
