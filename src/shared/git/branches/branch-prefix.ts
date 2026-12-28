import type { BranchPrefixStrategy } from '../../ui-chrome/ui-chrome-types'
import { foldLatinAccents } from '../../text/latin-accent-folding'

/** The branch-prefix settings slice the prefix helpers read. */
export type BranchPrefixSettings = {
  branchPrefix: BranchPrefixStrategy
  branchPrefixCustom?: string
}

/** Share strategy-to-raw-prefix selection between branch creation and live settings feedback; null disables prefixing. */
export function selectBranchPrefixInput(
  settings: Omit<BranchPrefixSettings, 'branchPrefix'> & { branchPrefix: string },
  gitUsername: string | null
): string | null | void {
  switch (settings.branchPrefix) {
    case 'git-username':
      return gitUsername
    case 'custom':
      return settings.branchPrefixCustom ?? null
    case 'none':
      return null
  }
}

/** Strip non-ASCII characters (including Chinese) from each prefix segment while preserving invalid ASCII Git chars for validation. */
export function stripNonAsciiFromBranchPrefix(rawPrefix: string): string {
  return foldLatinAccents(rawPrefix)
    .split('/')
    .map((segment) => {
      let ascii = ''
      for (let index = 0; index < segment.length; index += 1) {
        if (segment.charCodeAt(index) <= 0x7f) {
          ascii += segment[index]
        }
      }
      return ascii.trim()
    })
    .filter(Boolean)
    .join('/')
}

/** Normalize whitespace/slash runs and strip non-ASCII before prefix/leaf joining so new branches stay English ASCII. */
export function normalizeBranchPrefix(rawPrefix: string): string {
  return stripNonAsciiFromBranchPrefix(rawPrefix)
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/{2,}/g, '/')
}

// Ref-reserved characters git check-ref-format rejects inside a branch name.
const INVALID_BRANCH_PREFIX_CHARS = /[~^:?*[\\]/

/** Check ASCII controls/spaces by code point, matching sanitizeWorktreeDisplayName without a forbidden control regex. */
function hasControlOrSpace(value: string): boolean {
  return [...value].some((char) => {
    const code = char.charCodeAt(0)
    return code <= 0x20 || code === 0x7f
  })
}

/** Mirror relevant check-ref-format rules for live feedback, returning translatable reason codes. Git remains authoritative during creation. */
export function getBranchPrefixIssue(
  rawPrefix: string,
  hostPlatform: NodeJS.Platform | null
): 'invalid-characters' | null {
  const normalized = normalizeBranchPrefix(rawPrefix)
  if (!normalized) {
    // Empty after normalization (including non-ASCII-only input) means "no prefix" — valid.
    return null
  }
  // Git bars a trailing dot only on the full branch name, but Windows can't store any ref folder ending in one.
  const disallowTrailingDot = hostPlatform === 'win32' || hostPlatform === null
  if (
    hasControlOrSpace(normalized) ||
    INVALID_BRANCH_PREFIX_CHARS.test(normalized) ||
    normalized.includes('..') ||
    normalized.includes('@{') ||
    normalized.startsWith('-') ||
    normalized
      .split('/')
      .some(
        (seg) =>
          seg.startsWith('.') || seg.endsWith('.lock') || (disallowTrailingDot && seg.endsWith('.'))
      )
  ) {
    return 'invalid-characters'
  }
  return null
}

/** Fail configured prefixes early on worktree creation with clear errors instead of later check-ref-format failures. */
export function assertBranchPrefixValid(prefix: string, hostPlatform: NodeJS.Platform): void {
  if (getBranchPrefixIssue(prefix, hostPlatform) !== null) {
    throw new Error(
      `Branch prefix "${prefix}" contains characters git rejects — update it in Settings → Git`
    )
  }
}
