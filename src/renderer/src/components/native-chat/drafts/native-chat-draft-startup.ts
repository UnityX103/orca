import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { retryReadyLaunchDrafts } from '@/store/native-chat/drafts/native-chat-launch-draft-recovery'
import { useAppStore } from '../../../store/index'
import { resolveNativeChatDraftOwner } from '@/store/native-chat/drafts/native-chat-draft-owner'
import {
  hydrateNativeChatComposerDrafts,
  waitForNativeChatComposerDrafts
} from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import { setNativeChatComposerDraftOwnerResolver } from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import { recheckNativeChatComposerDraftImagesIn } from '@/components/native-chat/drafts/native-chat-composer-draft-image-check'
import { hydrateNativeChatPromptStash } from '@/components/native-chat/drafts/native-chat-prompt-stash-store'
import { emitPromptStashChangedWindowEvent } from '@/lib/prompt-stash-changed-window-event'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'

// Bound startup waiting; a late load still fills drafts the user has not edited.
const DRAFT_LOAD_WAIT_MS = 1_500

/** Before any startup step, so a step that fails can't leave the drafts unloaded. */
export function startNativeChatDraftLoad(): (() => void) | undefined {
  setNativeChatComposerDraftOwnerResolver((scopeKey) =>
    resolveNativeChatDraftOwner(useAppStore.getState(), scopeKey)
  )
  // Before the load: a removal after a draft's restore check must reach it.
  const stopRechecks = window.api?.ui?.onAgentSessionUploadRemoved?.(
    recheckNativeChatComposerDraftImagesIn
  )
  const stopStashEvents = window.api?.runtime?.onPromptStashChanged?.(({ workspaceId }) =>
    emitPromptStashChangedWindowEvent(LOCAL_EXECUTION_HOST_ID, workspaceId)
  )
  const stopRecovery = subscribeAppStoreKeys(
    ['unifiedTabsByWorktree', 'worktreesByRepo', 'repos'],
    retryReadyLaunchDrafts
  )
  void hydrateNativeChatComposerDrafts()

  void hydrateNativeChatPromptStash()
  return () => {
    stopRecovery()
    stopRechecks?.()
    stopStashEvents?.()
  }
}

/** Overlap draft loading with the session read so composers show drafts on their first frame. */
export function waitForNativeChatDraftsAtStartup(): Promise<void> {
  return waitForNativeChatComposerDrafts(DRAFT_LOAD_WAIT_MS)
}
