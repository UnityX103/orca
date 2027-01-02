import { useEffect, useId, useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatImageSet } from './native-chat-image-notes'
import {
  formatNativeChatNoteTime,
  type NativeChatMediaNote,
  type NativeChatNoteTimeDigits
} from './native-chat-media-notes'

/** The notes list, in a small card over the picture. Arrow keys go from note to note. */
export function NativeChatMediaNotesPanel({
  notes,
  timeDigits,
  imageSet,
  onOpenNote
}: {
  notes: readonly NativeChatMediaNote[]
  /** Digits after the second that keep every noted frame's time apart. */
  timeDigits: NativeChatNoteTimeDigits
  imageSet?: NativeChatImageSet
  /** Closes the list and opens the note beside its number. */
  onOpenNote: (id: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const rows = useRef<HTMLDivElement>(null)
  const timeId = useId()
  useEffect(() => rows.current?.querySelector('button')?.focus(), [])

  const locationOf = (note: NativeChatMediaNote): string | null => {
    if (note.image && imageSet && imageSet.keys.length > 1) {
      const index = imageSet.keys.indexOf(note.image.key)
      if (index !== -1) {
        return t('components.native-chat.composer.imageNumber', 'Image #{{number}}', {
          number: index + 1
        })
      }
      return note.image.title
    }
    return note.time === undefined
      ? null
      : t('components.native-chat.notes.atTime', 'at {{time}}', {
          time: formatNativeChatNoteTime(note.time, timeDigits)
        })
  }

  return (
    <section
      ref={rows}
      aria-label={t('components.native-chat.notes.title', 'Notes')}
      onKeyDown={(event) => {
        const to = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
        const all = [...event.currentTarget.querySelectorAll<HTMLElement>('button')]
        const at = event.target instanceof HTMLElement ? all.indexOf(event.target) : -1
        if (to && at !== -1) {
          event.preventDefault()
          all[at + to]?.focus()
        }
      }}
      // Never taller than the room above the toolbar, which is below the middle of the window.
      className="scrollbar-sleek max-h-[min(15.5rem,42vh)] w-[280px] max-w-[calc(100vw-1.5rem)] overflow-y-auto overscroll-contain rounded-xl border border-media-paper-border bg-media-paper p-1.5 text-media-paper-foreground shadow-floating"
    >
      {notes.map((note) => {
        const location = locationOf(note)
        return (
          <button
            key={note.id}
            type="button"
            onClick={() => onOpenNote(note.id)}
            aria-label={t('components.native-chat.notes.editNote', 'Edit note {{number}}: {{text}}', {
              number: note.number,
              text: note.text
            })}
            // The label takes the place of what is inside, so the time/location is read as its description.
            aria-describedby={location === null ? undefined : `${timeId}-${note.id}`}
            className="flex w-full items-start gap-2 rounded-md p-1.5 text-left text-sm hover:bg-media-paper-hover focus-visible:bg-media-paper-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-media-note"
          >
            <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-media-note px-1 text-2xs font-semibold text-media-note-foreground tabular-nums">
              {note.number}
            </span>
            <span dir="auto" className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">
              {note.text}
            </span>
            {location === null ? null : (
              <span
                id={`${timeId}-${note.id}`}
                className="shrink-0 text-xs leading-5 text-media-paper-muted"
              >
                {location}
              </span>
            )}
          </button>
        )
      })}
    </section>
  )
}
