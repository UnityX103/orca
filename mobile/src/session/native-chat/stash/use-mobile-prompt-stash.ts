import { useCallback, useEffect, useRef, useState } from 'react'
import {
  MAX_NATIVE_CHAT_STASH_ENTRIES,
  type PromptStashDraft,
  type PromptStashEntry
} from '../../../../../src/shared/native-chat/prompt-stash/prompt-stash-types'
import { translate } from '../../../i18n/mobile-i18n'
import { useClipboardWriter } from '../../../platform/clipboard/clipboard'
import { triggerError, triggerSelection } from '../../../platform/haptics/haptics'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import { subscribeSharedClientEvents } from '../../../transport/connection/shared-client-events'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { readMobileNativeChatDraftInputs } from '../composer/drafts/mobile-native-chat-draft-inputs'
import { readMobileNativeChatDraftText } from '../composer/drafts/mobile-native-chat-draft-store'
import {
  applyPromptStashEntryToMobileDraft,
  clearStashedMobileDraft,
  createMobilePromptStashEntry,
  deleteMobilePromptStashEntry,
  listMobilePromptStash,
  MobilePromptStashHostUnsupportedError,
  takeMobilePromptStashEntry,
  updateMobilePromptStashEntry
} from './mobile-prompt-stash-operations'

const NO_ENTRIES: readonly PromptStashEntry[] = []

export type MobilePromptStashController = {
  readonly entries: readonly PromptStashEntry[]
  readonly loading: boolean
  readonly busy: boolean
  readonly supported: boolean
  readonly open: boolean
  readonly setOpen: (open: boolean) => void
  readonly refresh: () => Promise<void>
  readonly stashCurrentDraft: () => Promise<boolean>
  readonly applyEntry: (entry: PromptStashEntry) => Promise<boolean>
  readonly editEntry: (entryId: string, draft: PromptStashDraft) => Promise<boolean>
  readonly copyEntry: (entry: PromptStashEntry) => Promise<boolean>
  readonly deleteEntry: (entryId: string) => Promise<boolean>
}

export function useMobilePromptStash(args: {
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  draftScopeKey: string | null
  onToast?: (message: string, durationMs?: number) => void
}): MobilePromptStashController {
  const { client, connState, worktreeId, draftScopeKey, onToast } = args
  const clipboard = useClipboardWriter()
  const [entries, setEntries] = useState<readonly PromptStashEntry[]>(NO_ENTRIES)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [supported, setSupported] = useState(true)
  const [open, setOpen] = useState(false)
  const busyRef = useRef(false)
  const scopeEpochRef = useRef(0)

  const notify = useCallback(
    (message: string, durationMs?: number) => onToast?.(message, durationMs),
    [onToast]
  )

  const fail = useCallback(
    (message: string, durationMs = 2000) => {
      triggerError()
      notify(message, durationMs)
      return false
    },
    [notify]
  )

  const runBusy = useCallback(async (work: () => Promise<boolean>): Promise<boolean> => {
    if (busyRef.current) {
      return false
    }
    busyRef.current = true
    setBusy(true)
    try {
      return await work()
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }, [])

  const connected = Boolean(client && worktreeId && connState === 'connected')
  const refresh = useCallback(async () => {
    const epoch = ++scopeEpochRef.current
    if (!connected || !client) {
      return
    }
    setLoading(true)
    try {
      const next = await listMobilePromptStash(client, worktreeId)
      if (scopeEpochRef.current === epoch) {
        setSupported(true)
        setEntries(next)
      }
    } catch (error) {
      if (
        scopeEpochRef.current === epoch &&
        error instanceof MobilePromptStashHostUnsupportedError
      ) {
        setSupported(false)
        setEntries(NO_ENTRIES)
      }
    } finally {
      if (scopeEpochRef.current === epoch) {
        setLoading(false)
      }
    }
  }, [client, connState, worktreeId])

  useEffect(() => {
    setEntries(NO_ENTRIES)
    setSupported(true)
    if (!connected || !client) {
      return
    }
    void refresh()
    return subscribeSharedClientEvents(client, (event) => {
      if (
        (event.type === 'promptStashChanged' &&
          (!event.workspaceId || event.workspaceId === worktreeId)) ||
        (event.type === 'ready' && 'replayed' in event && event.replayed)
      ) {
        void refresh()
      }
    })
  }, [client, connState, refresh, worktreeId])

  const stashCurrentDraft = useCallback(async (): Promise<boolean> => {
    if (!client || !worktreeId || !draftScopeKey || connState !== 'connected') {
      return false
    }
    const text = readMobileNativeChatDraftText(draftScopeKey)
    const inputs = readMobileNativeChatDraftInputs(draftScopeKey)
    if (text.trim().length === 0 && inputs.images.length === 0) {
      return false
    }
    if ((inputs.pending ?? 0) > 0) {
      notify(
        translate(
          'chat.stash.attachmentStillSaving',
          'Still adding an attachment. Stash again once it finishes.'
        )
      )
      return false
    }
    return runBusy(async () => {
      try {
        const result = await createMobilePromptStashEntry(client, {
          worktreeId,
          text,
          images: inputs.images.map((image) => ({ id: image.id, path: image.path })),
          source: { kind: 'composer' }
        })
        if (!result.ok) {
          return fail(
            translate(
              'chat.stash.full',
              'Stash holds {{max}} prompts. Apply or delete one to make room.',
              { max: MAX_NATIVE_CHAT_STASH_ENTRIES }
            ),
            2500
          )
        }
        setEntries(result.entries)
        clearStashedMobileDraft(
          draftScopeKey,
          text,
          inputs.images.map((image) => image.id)
        )
        triggerSelection()
        notify(translate('chat.stash.saved', 'Saved to workspace stash'))
        return true
      } catch (error) {
        if (error instanceof MobilePromptStashHostUnsupportedError) {
          setSupported(false)
          return fail(
            translate(
              'chat.stash.hostOutdated',
              'Update Orca on your computer to sync workspace stash.'
            ),
            2500
          )
        }
        return fail(translate('chat.stash.saveFailed', "Couldn't stash this draft."))
      }
    })
  }, [client, connState, draftScopeKey, fail, notify, runBusy, worktreeId])

  const applyEntry = useCallback(
    async (entry: PromptStashEntry): Promise<boolean> => {
      if (!client || !worktreeId || !draftScopeKey || connState !== 'connected') {
        return false
      }
      return runBusy(async () => {
        try {
          const taken = await takeMobilePromptStashEntry(client, { worktreeId, entryId: entry.id })
          setEntries(taken.entries)
          const outcome = applyPromptStashEntryToMobileDraft(draftScopeKey, taken.entry ?? entry)
          if (!outcome.applied) {
            return false
          }
          setOpen(false)
          triggerSelection()
          const partial = outcome.droppedImageCount > 0 || outcome.unavailableImageCount > 0
          notify(
            partial
              ? translate(
                  'chat.stash.appliedPartialImages',
                  'Applied to draft. Some attachments could not be added.'
                )
              : translate('chat.stash.applied', 'Applied to composer'),
            partial ? 2500 : undefined
          )
          return true
        } catch {
          return fail(translate('chat.stash.applyFailed', "Couldn't apply stashed entry."))
        }
      })
    },
    [client, connState, draftScopeKey, fail, notify, runBusy, worktreeId]
  )

  const editEntry = useCallback(
    async (entryId: string, draft: PromptStashDraft): Promise<boolean> => {
      if (!connected || !client || (draft.text.trim().length === 0 && draft.images.length === 0)) {
        return false
      }
      return runBusy(async () => {
        try {
          const updated = await updateMobilePromptStashEntry(client, { worktreeId, entryId, draft })
          if (!updated.ok) {
            void refresh()
            return fail(
              translate('chat.stash.editNotFound', 'This stashed entry is no longer available.')
            )
          }
          setEntries(updated.entries)
          triggerSelection()
          notify(translate('chat.stash.updated', 'Stash updated'))
          return true
        } catch {
          return fail(translate('chat.stash.editFailed', "Couldn't update stashed entry."))
        }
      })
    },
    [client, connState, fail, notify, refresh, runBusy, worktreeId]
  )

  const copyEntry = useCallback(
    async (entry: PromptStashEntry): Promise<boolean> => {
      const text = entry.draft.text.trim()
      if (!text) {
        return false
      }
      try {
        await clipboard.writeText(text)
        triggerSelection()
        notify(translate('chat.stash.copied', 'Copied to clipboard'))
        return true
      } catch {
        return fail(translate('chat.stash.copyFailed', "Couldn't copy text"), 1800)
      }
    },
    [clipboard, fail, notify]
  )

  const deleteEntry = useCallback(
    async (entryId: string): Promise<boolean> => {
      if (!connected || !client) {
        return false
      }
      return runBusy(async () => {
        try {
          const result = await deleteMobilePromptStashEntry(client, { worktreeId, entryId })
          setEntries(result.entries)
          triggerSelection()
          return result.deleted
        } catch {
          return fail(translate('chat.stash.deleteFailed', "Couldn't delete stashed entry."))
        }
      })
    },
    [client, connState, fail, runBusy, worktreeId]
  )

  return {
    entries,
    loading,
    busy,
    supported,
    open,
    setOpen,
    refresh,
    stashCurrentDraft,
    applyEntry,
    editEntry,
    copyEntry,
    deleteEntry
  }
}
