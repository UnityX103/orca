import { useState } from 'react'
import { Bookmark, Check, Film, Paperclip, Pencil, RotateCcw, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { NativeChatStashBadge } from './NativeChatStashBadge'
import type { StoredNativeChatStashEntry } from '../../drafts/native-chat-prompt-stash-storage'
import type { NativeChatComposerDraftImage } from '../../../../store/native-chat/drafts/native-chat-composer-draft-storage'
import { stashAttachmentName } from '../../drafts/native-chat-prompt-stash-attachment-fit'

const SNIPPET_MAX_CHARS = 90

export function nativeChatStashSnippet(
  entry: StoredNativeChatStashEntry,
  t: ReturnType<typeof useTranslate>
): string {
  const text = entry.draft.text.trim().replace(/\s+/g, ' ')
  if (text.length > 0) {
    if (text.length <= SNIPPET_MAX_CHARS) {
      return text
    }
    const last = text.charCodeAt(SNIPPET_MAX_CHARS - 1)
    const end = last >= 0xd800 && last <= 0xdbff ? SNIPPET_MAX_CHARS - 1 : SNIPPET_MAX_CHARS
    return `${text.slice(0, end).trimEnd()}…`
  }
  const images = entry.draft.images.length
  const files = Object.keys(entry.draft.pastedTextFiles ?? {}).length
  const attachments = images + files
  if (attachments === 0) {
    return t('components.native-chat.stash.emptySnippet', '(empty)')
  }
  return t('components.native-chat.stash.attachmentSnippet', '({{count}} attachments)', {
    count: attachments,
    defaultValue_one: '({{count}} attachment)'
  })
}

function attachmentCount(entry: StoredNativeChatStashEntry): number {
  return entry.draft.images.length + Object.keys(entry.draft.pastedTextFiles ?? {}).length
}

export function NativeChatStashMenu({
  entries,
  pulseKey,
  open,
  disabled,
  onOpenChange,
  onRestore,
  onEdit,
  onRemove
}: {
  entries: readonly StoredNativeChatStashEntry[]
  pulseKey: number
  open: boolean
  disabled?: boolean
  onOpenChange: (open: boolean) => void
  onRestore: (entry: StoredNativeChatStashEntry) => void
  onEdit?: (
    entry: StoredNativeChatStashEntry,
    next: { text: string; images: readonly NativeChatComposerDraftImage[] }
  ) => void
  onRemove: (entry: StoredNativeChatStashEntry) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const [now] = useState(() => Date.now())
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editText, setEditText] = useState('')
  const [editImages, setEditImages] = useState<readonly NativeChatComposerDraftImage[]>([])

  if (entries.length === 0) {
    return null
  }

  const startEditing = (entry: StoredNativeChatStashEntry): void => {
    setEditingId(entry.id)
    setEditText(entry.draft.text)
    setEditImages(entry.draft.images)
  }

  const cancelEditing = (): void => {
    setEditingId(null)
    setEditText('')
    setEditImages([])
  }

  const saveEditing = (entry: StoredNativeChatStashEntry): void => {
    if (!onEdit) {
      return
    }
    if (editText.trim() === '' && editImages.length === 0) {
      return
    }
    onEdit(entry, { text: editText, images: editImages })
    cancelEditing()
  }

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          cancelEditing()
        }
        onOpenChange(nextOpen)
      }}
    >
      <PopoverTrigger asChild>
        <span className="inline-flex">
          <NativeChatStashBadge
            count={entries.length}
            menuOpen={open}
            pulseKey={pulseKey}
            disabled={disabled}
            onToggle={() => onOpenChange(!open)}
          />
        </span>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        tone="menu"
        className="w-80"
        aria-label={t('components.native-chat.stash.menuLabel', 'Stashed prompts')}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <div className="flex flex-col gap-1 p-1">
          <div className="flex items-center gap-1.5 px-2 py-1.5 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
            <Bookmark className="size-3" />
            {t('components.native-chat.stash.menuTitle', 'Stash')}
          </div>
          <ul className="scrollbar-sleek max-h-80 overflow-y-auto">
            {entries.map((entry) => {
              const snippet = nativeChatStashSnippet(entry, t)
              const attachments = attachmentCount(entry)
              const isEditing = editingId === entry.id
              if (isEditing) {
                const canSave = editText.trim() !== '' || editImages.length > 0
                return (
                  <li
                    key={entry.id}
                    className="flex flex-col gap-1.5 rounded-sm border border-border bg-background/60 p-2"
                  >
                    <textarea
                      rows={4}
                      value={editText}
                      onChange={(event) => setEditText(event.target.value)}
                      aria-label={t(
                        'components.native-chat.stash.editInput',
                        'Edit stashed prompt'
                      )}
                      className="w-full resize-y rounded-sm border border-border bg-background px-2 py-1 text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    />
                    {editImages.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {editImages.map((image) => (
                          <span
                            key={image.id}
                            className="inline-flex max-w-full items-center gap-1 rounded-sm bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground"
                          >
                            <Paperclip className="size-2.5 shrink-0" />
                            <span className="truncate">
                              {image.unavailableName ?? stashAttachmentName(image.path)}
                            </span>
                            <button
                              type="button"
                              aria-label={t(
                                'components.native-chat.stash.removeAttachment',
                                'Remove attachment'
                              )}
                              className="rounded-xs hover:text-foreground"
                              onClick={() =>
                                setEditImages((prev) => prev.filter((item) => item.id !== image.id))
                              }
                            >
                              <X className="size-2.5" />
                            </button>
                          </span>
                        ))}
                      </div>
                    ) : null}
                    <div className="flex items-center justify-end gap-1">
                      <Button type="button" variant="ghost" size="xs" onClick={cancelEditing}>
                        {t('common.cancel', 'Cancel')}
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="xs"
                        disabled={!canSave}
                        onClick={() => saveEditing(entry)}
                      >
                        <Check className="mr-1 size-3" />
                        {t('common.save', 'Save')}
                      </Button>
                    </div>
                  </li>
                )
              }
              return (
                <li key={entry.id} className="group/stash flex items-start gap-1">
                  <button
                    type="button"
                    data-stash-restore="true"
                    onClick={() => onRestore(entry)}
                    className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-sm px-2 py-1.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="truncate text-xs text-popover-foreground">{snippet}</span>
                    <span className="flex items-center gap-2 text-2xs text-muted-foreground">
                      <span>{formatUiRelativeTime(entry.createdAt - now)}</span>
                      {entry.source?.kind === 'video-notes' ? (
                        <span className="inline-flex items-center gap-0.5 truncate">
                          <Film className="size-3 shrink-0" />
                          {entry.source.mediaName ?? entry.source.mediaPath ?? ''}
                        </span>
                      ) : null}
                      {attachments > 0 ? (
                        <span className="inline-flex items-center gap-0.5">
                          <Paperclip className="size-3" />
                          {attachments}
                        </span>
                      ) : null}
                    </span>
                  </button>
                  {onEdit ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t('components.native-chat.stash.edit', 'Edit stashed prompt')}
                      className="mt-1 shrink-0"
                      onClick={() => startEditing(entry)}
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('components.native-chat.stash.delete', 'Delete stashed prompt')}
                    className="mt-1 shrink-0"
                    onClick={() => onRemove(entry)}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </li>
              )
            })}
          </ul>
          <div className="flex items-center gap-1 px-2 pb-1 pt-0.5 text-2xs text-muted-foreground">
            <RotateCcw className="size-3" />
            {t('components.native-chat.stash.restoreHint', 'Restore appends after what you typed')}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
