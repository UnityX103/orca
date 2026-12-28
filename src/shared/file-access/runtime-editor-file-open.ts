import type { RuntimeNavigationTarget } from '../remote-runtime/session-graph/runtime-navigation'
import { isPositiveSafeInteger } from '../validation/positive-safe-integer'

export type RuntimeFileOpenResult = {
  worktree: string
  relativePath: string
  kind: 'markdown' | 'text' | 'binary' | 'image'
  opened: boolean
}

export type RuntimeFileOpenPosition = {
  line: number
  column?: number
}

export function isRuntimeFileOpenPosition(value: unknown): value is RuntimeFileOpenPosition {
  if (!value || typeof value !== 'object' || !('line' in value)) {
    return false
  }
  const column = 'column' in value ? value.column : undefined
  return (
    isPositiveSafeInteger(value.line) && (column === undefined || isPositiveSafeInteger(column))
  )
}

/** A file main opened itself, which a window shows: layout-owner builds, local window only. */
/** A file main opened itself, which a window shows: local window only. */
export type RuntimeEditorFileOpen = {
  worktreeId: string
  filePath: string
  relativePath: string
  runtimeEnvironmentId?: string | null
  navigation?: RuntimeNavigationTarget
  position?: RuntimeFileOpenPosition
}

/** `frameSeq`: the layout stream position whose frame draws the tab. */
export type RuntimeEditorTabReveal = RuntimeEditorFileOpen & { tabId: string; frameSeq?: number }
