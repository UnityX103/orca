import { AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT } from '../../../../../src/shared/agent-session/agent-session-attachments'
import type { PromptStashEntry } from '../../../../../src/shared/native-chat/prompt-stash/prompt-stash-types'
import {
  addMobileNativeChatDraftImages,
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs,
  removeMobileNativeChatDraftImages
} from '../composer/drafts/mobile-native-chat-draft-inputs'
import {
  editMobileNativeChatDraft,
  readMobileNativeChatDraftText
} from '../composer/drafts/mobile-native-chat-draft-store'

export {
  createMobilePromptStashEntry,
  deleteMobilePromptStashEntry,
  listMobilePromptStash,
  MobilePromptStashHostUnsupportedError,
  takeMobilePromptStashEntry,
  updateMobilePromptStashEntry,
  type MobilePromptStashRpcSender
} from './mobile-prompt-stash-rpc'

export function mergePromptStashText(currentText: string, restoredText: string): string {
  const trimmedRestored = restoredText.trimEnd()
  if (trimmedRestored.length === 0) {
    return currentText
  }
  if (currentText.trim().length === 0) {
    return trimmedRestored
  }
  return `${currentText.trimEnd()}\n\n${trimmedRestored}`
}

/** Appends a stashed prompt's text and usable images into the composer draft without sending. */
export function applyPromptStashEntryToMobileDraft(
  draftScopeKey: string,
  entry: PromptStashEntry
): {
  readonly applied: boolean
  readonly droppedImageCount: number
  readonly unavailableImageCount: number
} {
  const destination = mobileNativeChatDraftDestination(draftScopeKey)
  if (!destination.active) {
    return { applied: false, droppedImageCount: 0, unavailableImageCount: 0 }
  }
  const existingInputs = readMobileNativeChatDraftInputs(draftScopeKey)
  const existingPaths = new Set(existingInputs.images.map((image) => image.path))
  let unavailableImageCount = 0
  const usableImages = entry.draft.images.filter((image) => {
    if (!image.path || image.unavailableName) {
      unavailableImageCount += 1
      return false
    }
    return !existingPaths.has(image.path)
  })
  const availableSlots = Math.max(
    0,
    AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT - existingInputs.images.length
  )
  const acceptedImages = usableImages.slice(0, availableSlots)
  const droppedImageCount = usableImages.length - acceptedImages.length

  if (entry.draft.text.trimEnd().length > 0) {
    editMobileNativeChatDraft(draftScopeKey, (current) =>
      mergePromptStashText(current, entry.draft.text)
    )
  }
  if (acceptedImages.length > 0) {
    addMobileNativeChatDraftImages(
      destination,
      acceptedImages.map((image) => ({
        path: image.path,
        // Empty previewUri tells useMobileComposerImagePreview to read the PNG from the host.
        previewUri: ''
      }))
    )
  }
  return { applied: true, droppedImageCount, unavailableImageCount }
}

export function clearStashedMobileDraft(
  draftScopeKey: string,
  expectedText: string,
  imageIds: readonly string[]
): void {
  if (readMobileNativeChatDraftText(draftScopeKey) === expectedText) {
    editMobileNativeChatDraft(draftScopeKey, '')
  }
  if (imageIds.length > 0) {
    removeMobileNativeChatDraftImages(draftScopeKey, imageIds)
  }
}
