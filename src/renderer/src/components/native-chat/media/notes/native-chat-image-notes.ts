import {
  groupNativeChatNotesByFrame,
  nativeChatNotesText as formatNotes,
  type NativeChatMediaNote as MediaNote
} from '../../../../../../shared/native-chat/media-notes/media-notes-model'
import type { NativeChatMediaLoaded } from './native-chat-notes-handoff'

export type NativeChatImageSet = {
  keys: readonly string[]
  index: number
  select: (index: number) => void
}

// Keep the exact frame that was marked, even after its tile or blob URL leaves the cache.
export type NativeChatNoteImage = {
  key: string
  title: string
  loaded: NativeChatMediaLoaded
}

export type NativeChatMediaNote = MediaNote & { image?: NativeChatNoteImage }

export function nativeChatDeliveryGroups(
  notes: readonly NativeChatMediaNote[]
): NativeChatMediaNote[][] {
  if (!notes.some((note) => note.image)) {
    return groupNativeChatNotesByFrame(notes)
  }
  const groups = new Map<string | undefined, NativeChatMediaNote[]>()
  for (const note of notes) {
    const key = note.image?.key
    const group = groups.get(key)
    if (group) {
      group.push(note)
    } else {
      groups.set(key, [note])
    }
  }
  return [...groups.values()]
}

export function nativeChatNotesText(
  title: string,
  notes: readonly NativeChatMediaNote[],
  names: readonly (string | undefined)[] | null = []
): string {
  if (!notes.some((note) => note.image)) {
    return formatNotes(title, notes, names)
  }
  const groups = nativeChatDeliveryGroups(notes)
  return groups
    .map((group, index) => {
      const name = group[0]?.image?.title ?? title
      const stored = groups.length > 1 ? names?.[index] : undefined
      return formatNotes(stored ? `${name} (${stored})` : name, group, names === null ? null : [])
    })
    .join('\n\n')
}
