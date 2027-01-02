import { structuredAgentSessionIdOfDraftScope } from './native-chat-draft-scope'
import type { NativeChatComposerDraft } from './native-chat-composer-draft-storage'

const reportedDraftPresence = new Map<string, boolean>()

/** Reports structured-session unsent-draft transitions to main so finished dedicated item tabs stay open. */
export function syncStructuredDraftPresence(
  scope: string,
  draft?: Pick<NativeChatComposerDraft, 'text' | 'images'>
): void {
  const sessionId = structuredAgentSessionIdOfDraftScope(scope)
  if (!sessionId) {
    return
  }
  const hasDraft = Boolean(draft && (draft.text.trim().length > 0 || draft.images.length > 0))
  if ((reportedDraftPresence.get(sessionId) ?? false) === hasDraft) {
    return
  }
  if (hasDraft) {
    reportedDraftPresence.set(sessionId, true)
  } else {
    reportedDraftPresence.delete(sessionId)
  }
  if (typeof window !== 'undefined') {
    window.api?.nativeChat?.setDraftPresence?.({ sessionId, hasDraft })
  }
}

export function clearReportedStructuredDraftPresenceForTests(): void {
  reportedDraftPresence.clear()
}
