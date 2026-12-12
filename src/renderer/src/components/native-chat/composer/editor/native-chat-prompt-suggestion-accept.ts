import type { NativeChatComposerFieldProps } from '../../native-chat-composer-field-props'
import type { KeyboardEvent } from 'react'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

/** Puts the shown suggestion in the empty draft, as typing it would; nothing is sent. */
export function insertNativeChatPromptSuggestion(
  suggestion: string | undefined,
  input: NativeChatComposerInput | null,
  isComposing?: () => boolean
): boolean {
  if (
    !suggestion ||
    !input?.insertText ||
    input.disabled ||
    input.value !== '' ||
    isComposing?.()
  ) {
    return false
  }
  input.focus()
  input.insertText(suggestion)
  return true
}

function hasNoModifiers(event: KeyboardEvent<HTMLElement>): boolean {
  return !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey
}

function isRepeatedPlainEnter(event: KeyboardEvent<HTMLElement>): boolean {
  return event.key === 'Enter' && event.repeat && hasNoModifiers(event)
}

export function handleNativeChatSuggestionKey(
  event: KeyboardEvent<HTMLElement>,
  suggestion: string | undefined,
  input: NativeChatComposerInput | null,
  isComposing: () => boolean
): boolean {
  // A held Enter can repeat after filling a suggestion, when the draft is ready to send.
  if (isRepeatedPlainEnter(event)) {
    event.preventDefault()
    return true
  }
  if (
    !hasNoModifiers(event) ||
    (event.key !== 'Enter' && event.key !== 'Tab' && event.key !== 'ArrowRight') ||
    isImeOwnedKeyboardEvent(event) ||
    !insertNativeChatPromptSuggestion(suggestion, input, isComposing)
  ) {
    return false
  }
  event.preventDefault()
  return true
}

export function nativeChatSuggestionCount(
  autocomplete: NativeChatComposerFieldProps['autocomplete'],
  mentionFiles: NativeChatComposerFieldProps['mentionFiles']
): number {
  return autocomplete.mode === 'slash'
    ? autocomplete.items.length
    : autocomplete.mode === 'mention'
      ? mentionFiles.files.length
      : 0
}
