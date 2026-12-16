import { useCallback, useState } from 'react'
import type { NativeChatMediaNote } from '../../../../../src/shared/native-chat/media-notes/media-notes-model'
import { translate } from '../../../i18n/mobile-i18n'
import { useClipboardWriter } from '../../../platform/clipboard/clipboard'
import { triggerError, triggerSelection } from '../../../platform/haptics/haptics'
import { MobilePromptStashHostUnsupportedError } from '../../../session/native-chat/stash/mobile-prompt-stash-operations'
import {
  saveMobileVideoNotesToWorkspaceStash,
  type CapturedMobileVideoFrame
} from './mobile-video-frame-capture'
import {
  formatMobileVideoNotesForClipboard,
  type MobileVideoAnnotationContext
} from './mobile-video-notes-state'

export function useMobileVideoNoteDelivery({
  context,
  notes,
  capturing,
  snapshotsRef,
  videoRef,
  showStatus,
  clearStatus,
  onSavedToStash
}: {
  context: MobileVideoAnnotationContext | null
  notes: readonly NativeChatMediaNote[]
  capturing: boolean
  snapshotsRef: React.RefObject<CapturedMobileVideoFrame[]>
  videoRef: React.RefObject<HTMLMediaElement | null>
  showStatus: (message: string, autoClearMs?: number) => void
  clearStatus: () => void
  onSavedToStash: () => void
}) {
  const clipboard = useClipboardWriter()
  const [savingStash, setSavingStash] = useState(false)

  const copyNotes = useCallback(async () => {
    if (notes.length === 0 || !context) {
      return
    }
    const text = formatMobileVideoNotesForClipboard(context.mediaPath, notes)
    try {
      await clipboard.writeText(text)
      triggerSelection()
      showStatus(translate('files.videoAnnotate.copied', 'Annotations copied'), 2200)
    } catch {
      triggerError()
      showStatus(translate('files.videoAnnotate.copyFailed', "Couldn't copy annotations"), 2500)
    }
  }, [clipboard, context, notes, showStatus])

  const saveToStash = useCallback(async () => {
    if (notes.length === 0 || !context?.client || !context.worktreeId || savingStash || capturing) {
      return
    }
    setSavingStash(true)
    clearStatus()
    try {
      const result = await saveMobileVideoNotesToWorkspaceStash({
        client: context.client,
        worktreeId: context.worktreeId,
        mediaPath: context.mediaPath,
        mediaName: context.mediaName,
        notes,
        snapshots: snapshotsRef.current,
        video: videoRef.current instanceof HTMLVideoElement ? videoRef.current : null
      })
      if (!result.ok) {
        triggerError()
        showStatus(
          translate(
            'files.videoAnnotate.stashFull',
            'This workspace stash is full. Apply or delete an entry first.'
          ),
          3000
        )
        return
      }
      onSavedToStash()
      triggerSelection()
      showStatus(
        translate(
          'files.videoAnnotate.savedToStash',
          'Saved to this workspace’s stash. Open chat stash to edit or apply.'
        ),
        3200
      )
    } catch (error) {
      triggerError()
      if (error instanceof MobilePromptStashHostUnsupportedError) {
        showStatus(
          translate(
            'chat.stash.hostOutdated',
            'Update Orca on your computer to sync workspace stash.'
          ),
          3000
        )
      } else {
        showStatus(
          translate('files.videoAnnotate.stashFailed', "Couldn't save annotations to stash."),
          2800
        )
      }
    } finally {
      setSavingStash(false)
    }
  }, [
    capturing,
    clearStatus,
    context,
    notes,
    onSavedToStash,
    savingStash,
    showStatus,
    snapshotsRef,
    videoRef
  ])

  return { savingStash, copyNotes, saveToStash }
}
