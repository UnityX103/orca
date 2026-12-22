import { GENERATED_NOTE_IMAGE_MAX_EDGE } from './generated-note-image'
import { AGENT_SESSION_ATTACHMENT_NAME_MAX_BYTES } from '../../agent-session/agent-session-attachments'

export type NativeChatNoteMark =
  | { kind: 'pin'; x: number; y: number }
  | { kind: 'box'; x: number; y: number; width: number; height: number }

export type NativeChatNotesSource = { path?: string; url?: string; connectionId?: string }

export type NativeChatMediaNote = {
  id: string
  number: number
  text: string
  mark: NativeChatNoteMark
  time?: number
}

export const NATIVE_CHAT_NOTE_IMAGE_MAX_EDGE = GENERATED_NOTE_IMAGE_MAX_EDGE
export const NATIVE_CHAT_NOTE_TEXT_MAX = 2000
export const NATIVE_CHAT_NOTE_MAX_FRAMES = 30

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value))

export function nativeChatNoteMarkFromDrag(
  start: { x: number; y: number },
  end: { x: number; y: number },
  minSize = 0.01
): NativeChatNoteMark {
  const x = clamp01(Math.min(start.x, end.x))
  const y = clamp01(Math.min(start.y, end.y))
  const width = clamp01(Math.max(start.x, end.x)) - x
  const height = clamp01(Math.max(start.y, end.y)) - y
  if (width < minSize && height < minSize) {
    return { kind: 'pin', x: clamp01(start.x), y: clamp01(start.y) }
  }
  return { kind: 'box', x, y, width, height }
}

export function moveNativeChatNoteMark(
  mark: NativeChatNoteMark,
  dx: number,
  dy: number
): NativeChatNoteMark {
  if (mark.kind === 'pin') {
    return { kind: 'pin', x: clamp01(mark.x + dx), y: clamp01(mark.y + dy) }
  }
  return {
    ...mark,
    x: Math.min(1 - mark.width, Math.max(0, mark.x + dx)),
    y: Math.min(1 - mark.height, Math.max(0, mark.y + dy))
  }
}

// Clamping a box to 1 - width can round its original edge by a few floating-point steps.
const sameCoordinate = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9

export function nativeChatSameNoteMark(a: NativeChatNoteMark, b: NativeChatNoteMark): boolean {
  if (!sameCoordinate(a.x, b.x) || !sameCoordinate(a.y, b.y)) {
    return false
  }
  if (a.kind === 'box' && b.kind === 'box') {
    return sameCoordinate(a.width, b.width) && sameCoordinate(a.height, b.height)
  }
  return a.kind === b.kind
}

export function renumberNativeChatNotes<T extends NativeChatMediaNote>(
  notes: readonly T[],
  offset = 0
): T[] {
  return notes.map((note, index) => ({ ...note, number: offset + index + 1 }))
}

export function nativeChatNotesNumberedAfter<T extends NativeChatMediaNote>(
  notes: readonly T[],
  after: number
): T[] {
  const lowest = notes.reduce((min, note) => Math.min(min, note.number), Infinity)
  if (notes.length === 0 || lowest > after) {
    return [...notes]
  }
  const byNumber = [...notes].sort((a, b) => a.number - b.number)
  const next = new Map(byNumber.map((note, index) => [note.id, after + index + 1]))
  return notes.map((note) => ({ ...note, number: next.get(note.id) ?? note.number }))
}

export function nativeChatSameNoteFrame(a: number | undefined, b: number | undefined): boolean {
  return (
    a === b || (a !== undefined && b !== undefined && Math.round(a * 1000) === Math.round(b * 1000))
  )
}

export function groupNativeChatNotesByFrame<T extends NativeChatMediaNote>(
  notes: readonly T[]
): T[][] {
  const groups: T[][] = []
  for (const note of notes) {
    const group = groups.find((candidate) => nativeChatSameNoteFrame(candidate[0]?.time, note.time))
    if (group) {
      group.push(note)
    } else {
      groups.push([note])
    }
  }
  return groups.sort((a, b) => (a[0]?.time ?? 0) - (b[0]?.time ?? 0))
}

export type NativeChatNoteTimeDigits = 0 | 1 | 2 | 3

const toMilliseconds = (time: number): number => Math.max(0, Math.round(time * 1000))

export function formatNativeChatNoteTime(time: number, digits: NativeChatNoteTimeDigits): string {
  const ms = toMilliseconds(time)
  const whole = Math.floor(ms / 1000)
  const minutes = Math.floor(whole / 60)
  const seconds = String(whole % 60).padStart(2, '0')
  const fraction =
    digits > 0
      ? `.${String(ms % 1000)
          .padStart(3, '0')
          .slice(0, digits)}`
      : ''
  return `${minutes}:${seconds}${fraction}`
}

export function nativeChatNoteTimeDigits(
  notes: readonly NativeChatMediaNote[]
): NativeChatNoteTimeDigits {
  const frames = groupNativeChatNotesByFrame(notes).flatMap((group) =>
    group[0]?.time === undefined ? [] : [toMilliseconds(group[0].time)]
  )
  for (const digits of [0, 1, 2] as const) {
    const unit = 10 ** (3 - digits)
    if (new Set(frames.map((ms) => Math.floor(ms / unit))).size === frames.length) {
      return digits
    }
  }
  return 3
}

const noteLine = (note: NativeChatMediaNote): string =>
  `${note.number}. ${note.text.trim().replace(/\r?\n/g, ' ')}`

export function nativeChatNotesText(
  mediaName: string,
  notes: readonly NativeChatMediaNote[],
  frameNames: readonly (string | undefined)[] | null = []
): string {
  const groups = groupNativeChatNotesByFrame(notes)
  const media = nativeChatOneLineName(mediaName)
  if (groups.every((group) => group[0]?.time === undefined)) {
    if (frameNames === null) {
      // A clipboard copy has no marked image. Keep each location relative to the original.
      const percent = (value: number): string => `${Number((value * 100).toFixed(4))}%`
      return [
        `Notes on ${media} (positions from top left):`,
        ...notes.map(({ number, text, mark }) => {
          const origin = `x=${percent(mark.x)}, y=${percent(mark.y)}`
          const size =
            mark.kind === 'box'
              ? `, width=${percent(mark.width)}, height=${percent(mark.height)}`
              : ''
          return `${number}. [${mark.kind} ${origin}${size}] ${text.trim().replace(/\r?\n/g, ' ')}`
        })
      ].join('\n')
    }
    return [
      `Notes on ${media} (numbered marks in the attached image):`,
      ...groups.flat().map(noteLine)
    ].join('\n')
  }
  const digits = nativeChatNoteTimeDigits(notes)
  const frames = groups.flatMap((group, index) => {
    const time = group[0]?.time ?? 0
    const at = formatNativeChatNoteTime(time, digits)
    const name =
      frameNames === null
        ? null
        : nativeChatOneLineName(frameNames[index] ?? nativeChatNotesImageName(media, time, digits))
    return [name ? `At ${at} (${name}):` : `At ${at}:`, ...group.map(noteLine)]
  })
  return [`Notes on ${media}:`, ...frames].join('\n')
}

const SENT_IMAGE_NOTES_HEAD = /^Notes on .+ \(numbered marks in the attached image\):$/
const SENT_VIDEO_NOTES_HEAD = /^Notes on .+:$/
const SENT_FRAME_NOTES_HEAD = /^At \d+:\d{2}(?:\.\d{1,3})?(?: \(.+\))?:$/

export function nativeChatSentNotesNumberMax(text: string): number {
  let max = 0
  let state: 'none' | 'video' | 'image' | 'frame' = 'none'
  for (const line of text.split(/\r?\n/)) {
    const numbered = state === 'image' || state === 'frame' ? /^(\d+)\. /.exec(line) : null
    if (numbered) {
      max = Math.max(max, Number(numbered[1]))
    } else if (SENT_IMAGE_NOTES_HEAD.test(line)) {
      state = 'image'
    } else if ((state === 'video' || state === 'frame') && SENT_FRAME_NOTES_HEAD.test(line)) {
      state = 'frame'
    } else {
      state = SENT_VIDEO_NOTES_HEAD.test(line) ? 'video' : 'none'
    }
  }
  return max
}

export function nativeChatNotesImageName(
  mediaName: string,
  time: number | undefined,
  digits: NativeChatNoteTimeDigits = 0
): string {
  // Strip any leading folder segments so a relative workspace path yields a safe attachment filename.
  const fileName = nativeChatPathFileName(nativeChatOneLineName(mediaName))
  const stem = fileName.replace(/\.[^.]+$/, '')
  const marked = /^(.+)-notes(?:-(\d+))?$/.exec(stem)
  const base = marked ? marked[1] : stem
  const generation = marked ? Number(marked[2] ?? 1) + 1 : 1
  const frame =
    time === undefined ? '' : `-${formatNativeChatNoteTime(time, digits).replace(':', '_')}s`
  const tail = `${frame}-notes${generation > 1 ? `-${generation}` : ''}.png`
  const room = AGENT_SESSION_ATTACHMENT_NAME_MAX_BYTES - utf8Bytes(tail) - NOTES_GENERATION_ROOM
  return `${fitUtf8(base, room)}${tail}`
}

const NOTES_GENERATION_ROOM = 8

const utf8 = new TextEncoder()
function utf8Bytes(text: string): number {
  return utf8.encode(text).byteLength
}

function fitUtf8(text: string, maxBytes: number): string {
  if (utf8Bytes(text) <= maxBytes) {
    return text
  }
  let kept = ''
  let bytes = 0
  for (const character of text) {
    bytes += utf8Bytes(character)
    if (bytes > maxBytes) {
      break
    }
    kept += character
  }
  return kept
}

export function nativeChatUniqueNotesImageName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) {
    return name
  }
  const marked = /^(.+)-notes(?:-(\d+))?\.png$/.exec(name)
  const base = marked ? `${marked[1]}-notes` : name.replace(/\.png$/i, '')
  const after = marked?.[2] ? Number(marked[2]) + 1 : 2
  const start = Number.isSafeInteger(after + taken.size) ? after : 2
  for (let generation = start; generation <= start + taken.size; generation += 1) {
    if (!taken.has(`${base}-${generation}.png`)) {
      return `${base}-${generation}.png`
    }
  }
  return `${base}-${start + taken.size + 1}.png`
}

export function nativeChatOneLineName(name: string): string {
  return name.replace(/\p{Cc}+/gu, ' ')
}

export function nativeChatPathFileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

export function nativeChatNoteImageSize(
  width: number,
  height: number
): {
  width: number
  height: number
} {
  const scale = Math.min(1, NATIVE_CHAT_NOTE_IMAGE_MAX_EDGE / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  }
}
