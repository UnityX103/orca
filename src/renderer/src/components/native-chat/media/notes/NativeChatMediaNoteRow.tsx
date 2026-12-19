import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatMediaNote } from './native-chat-media-notes'
import type { NativeChatNotesEditor } from './use-native-chat-notes-editor'

export function NoteNumber({ number }: { number: number }): React.JSX.Element {
  return (
    <span className="flex size-[18px] shrink-0 items-center justify-center rounded-full bg-media-note text-2xs font-semibold text-media-note-foreground">
      {number}
    </span>
  )
}

export function NoteRow({
  note,
  location,
  editor
}: {
  note: NativeChatMediaNote
  location: string | null
  editor: NativeChatNotesEditor
}): React.JSX.Element {
  const t = useTranslate()
  const { imageSet } = editor
  const index = note.image && imageSet ? imageSet.keys.indexOf(note.image.key) : undefined
  const current =
    index !== undefined && imageSet && imageSet.keys.length > 1 && index === imageSet.index
  const label = t('components.native-chat.notes.editNote', 'Edit note {{number}}: {{text}}', {
    number: note.number,
    text: note.text
  })
  return (
    <div
      className={cn(
        'group/note relative rounded-md hover:bg-media-paper-hover focus-within:bg-media-paper-hover',
        current && 'bg-media-paper-hover'
      )}
    >
      <button
        type="button"
        onClick={() => editor.open(note.id)}
        aria-label={location ? `${label}, ${location}` : label}
        disabled={index === -1}
        aria-current={current ? 'location' : undefined}
        className="flex w-full items-start gap-2 rounded-md p-1.5 text-left text-sm focus-visible:outline-2 focus-visible:outline-media-note disabled:opacity-50"
      >
        <NoteNumber number={note.number} />
        <span className="min-w-0 flex-1">
          <span className="block whitespace-pre-wrap break-words">{note.text}</span>
          {location ? (
            <span className="block truncate text-xs text-media-paper-muted" title={location}>
              {location}
            </span>
          ) : null}
        </span>
      </button>
      {/* Laid over the row's end, so the note text keeps the full width until it is needed. */}
      <span className="absolute top-1 right-1 opacity-0 group-hover/note:opacity-100 group-focus-within/note:opacity-100">
        <Button
          type="button"
          variant="media-paper"
          size="xs"
          onClick={() => editor.remove(note.id)}
          aria-label={t('components.native-chat.notes.removeNote', 'Remove note {{number}}', {
            number: note.number
          })}
        >
          {t('components.native-chat.notes.remove', 'Remove')}
        </Button>
      </span>
    </div>
  )
}
