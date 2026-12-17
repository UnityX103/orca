import { replaceKnownEmojiWithShortcodes } from '../../text/emoji-shortcode-catalog'
import { foldLatinAccents } from '../../text/latin-accent-folding'

/** True when a string contains any non-ASCII character (such as Chinese / CJK). */
export function containsNonAscii(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) > 0x7f) {
      return true
    }
  }
  return false
}

/** Extract an English ASCII-safe segment from arbitrary text, returning `''` when none remains. */
export function sanitizeEnglishAsciiSegment(input: string): string {
  return foldLatinAccents(replaceKnownEmojiWithShortcodes(input))
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.-]+|[.-]+$/g, '')
}

/** Extract an English ASCII-safe slash-separated branch name, returning `''` when nothing usable remains. */
export function sanitizeEnglishBranchNameShared(input: string): string {
  return foldLatinAccents(replaceKnownEmojiWithShortcodes(input))
    .split('/')
    .map((segment) => sanitizeEnglishAsciiSegment(segment).replace(/-?\.lock$/, '-lock'))
    .filter(Boolean)
    .join('/')
}

/** Extract an English ASCII-safe flat folder/workspace name, returning `''` when nothing usable remains. */
export function sanitizeEnglishWorkspaceNameShared(input: string): string {
  return sanitizeEnglishAsciiSegment(input.replaceAll('/', '-'))
}
