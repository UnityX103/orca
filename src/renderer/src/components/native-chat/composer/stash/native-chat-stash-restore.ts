import { isBrowserAttachmentToken } from '@/lib/files/drop/browser-attachment-files'
import { isAgentSessionAttachmentStorePath } from '../../../../../../shared/agent-session/agent-session-attachments'
import { stageNativeChatDraftFile } from '../../../../store/native-chat/drafts/native-chat-draft-attachment-staging'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft,
  isNativeChatComposerDraftUnsaved
} from '../../../../store/native-chat/drafts/native-chat-composer-draft-store'
import { nativeChatComposerDraftWriteSettled } from '../../../../store/native-chat/drafts/native-chat-composer-draft-persistence'
import { takeNativeChatStashEntry } from '../../drafts/native-chat-prompt-stash-store'
import type {
  NativeChatStashScope,
  StoredNativeChatStashEntry
} from '../../drafts/native-chat-prompt-stash-storage'
import { stashAttachmentName } from '../../drafts/native-chat-prompt-stash-attachment-fit'
import {
  degradeMissingImages,
  mergeRestoredDraft,
  missingPaths
} from './native-chat-stash-draft-transfer'

export type RestoreStashDraftOutcome = 'not_saved' | 'not_removed' | 'missing_attachments' | 'ok'

export async function restoreNativeChatStashEntryToComposer(
  scope: NativeChatStashScope,
  draftScopeKey: string,
  entry: StoredNativeChatStashEntry
): Promise<RestoreStashDraftOutcome> {
  const images = entry.draft.images
  const pastes = Object.entries(entry.draft.pastedTextFiles ?? {})
  const [missingImages, missingPastes] = await Promise.all([
    missingPaths(images),
    missingPaths(pastes.map(([id, path]) => ({ id, path })))
  ])
  const restoredImages = degradeMissingImages(images, missingImages)
  const pastedTextFiles: Record<string, string> = {}
  const pastedTextUnavailable: Record<string, string> = {
    ...entry.draft.pastedTextUnavailable
  }
  for (const [id, path] of pastes) {
    if (missingPastes.has(id)) {
      pastedTextUnavailable[id] = stashAttachmentName(path)
    } else if (path) {
      pastedTextFiles[id] = path
    }
  }
  for (const image of restoredImages) {
    if (image.path && !image.connectionId && !isAgentSessionAttachmentStorePath(image.path)) {
      stageNativeChatDraftFile(draftScopeKey, image.path)
    }
  }
  for (const path of Object.values(pastedTextFiles)) {
    if (path && !isBrowserAttachmentToken(path) && !isAgentSessionAttachmentStorePath(path)) {
      stageNativeChatDraftFile(draftScopeKey, path)
    }
  }
  const current = readNativeChatComposerDraft(draftScopeKey)
  const merged = mergeRestoredDraft(current, entry.draft)
  const held = new Set(current.images.map((image) => image.id))
  updateNativeChatComposerDraft(
    draftScopeKey,
    {
      text: merged.text,
      document: merged.document,
      pastedTextFiles: { ...current.pastedTextFiles, ...pastedTextFiles },
      pastedTextUnavailable: { ...current.pastedTextUnavailable, ...pastedTextUnavailable },
      images: [...current.images, ...restoredImages.filter((image) => !held.has(image.id))]
    },
    'immediate'
  )
  const settled = await nativeChatComposerDraftWriteSettled(draftScopeKey)
  if (!settled || isNativeChatComposerDraftUnsaved(draftScopeKey)) {
    return 'not_saved'
  }
  // Use take (not delete) so prompt-stash image files stay on disk for the composer to send.
  const removed = (await takeNativeChatStashEntry(scope, entry.id)) !== null
  if (!removed) {
    return 'not_removed'
  }
  return missingImages.size + missingPastes.size > 0 ? 'missing_attachments' : 'ok'
}
