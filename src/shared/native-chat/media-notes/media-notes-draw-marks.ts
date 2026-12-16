import type { NativeChatMediaNote, NativeChatNoteMark } from './media-notes-model'

// Fixed colors so marked images read consistently regardless of theme.
export const NATIVE_CHAT_NOTE_MARK_BLUE = '#2f5bd3'
export const NATIVE_CHAT_NOTE_MARK_FILL = 'rgba(47, 91, 211, 0.16)'
export const NATIVE_CHAT_NOTE_MARK_EDGE = '#ffffff'

export type MediaNotesCanvas2D = {
  lineWidth: number
  fillStyle: string | object
  strokeStyle: string | object
  font: string
  textAlign: 'left' | 'right' | 'center' | 'start' | 'end'
  textBaseline: 'top' | 'hanging' | 'middle' | 'alphabetic' | 'ideographic' | 'bottom'
  fillRect: (x: number, y: number, w: number, h: number) => void
  strokeRect: (x: number, y: number, w: number, h: number) => void
  beginPath: () => void
  moveTo: (x: number, y: number) => void
  lineTo: (x: number, y: number) => void
  arc: (x: number, y: number, radius: number, startAngle: number, endAngle: number) => void
  fill: () => void
  stroke: () => void
  fillText: (text: string, x: number, y: number) => void
}

export function nativeChatNoteBadgePoint(
  mark: NativeChatNoteMark,
  width: number,
  height: number,
  radius: number
): { x: number; y: number } {
  const inside = (value: number, size: number): number =>
    Math.min(Math.max(value, radius), Math.max(radius, size - radius))
  const point =
    mark.kind === 'box'
      ? { x: mark.x * width, y: mark.y * height }
      : { x: mark.x * width + radius * 0.8, y: mark.y * height - radius * 1.1 }
  return { x: inside(point.x, width), y: inside(point.y, height) }
}

export function drawNativeChatNoteMarks(
  context: MediaNotesCanvas2D,
  width: number,
  height: number,
  notes: readonly NativeChatMediaNote[]
): void {
  const unit = Math.max(width, height) / 1000
  const radius = Math.max(9, 14 * unit)
  for (const note of notes) {
    const { mark } = note
    context.lineWidth = Math.max(2, 3 * unit)
    if (mark.kind === 'box') {
      const box = [
        mark.x * width,
        mark.y * height,
        mark.width * width,
        mark.height * height
      ] as const
      context.fillStyle = NATIVE_CHAT_NOTE_MARK_FILL
      context.fillRect(...box)
      context.strokeStyle = NATIVE_CHAT_NOTE_MARK_BLUE
      context.strokeRect(...box)
    } else {
      const badge = nativeChatNoteBadgePoint(mark, width, height, radius)
      context.strokeStyle = NATIVE_CHAT_NOTE_MARK_BLUE
      context.beginPath()
      context.moveTo(mark.x * width, mark.y * height)
      context.lineTo(badge.x, badge.y)
      context.stroke()
    }
    const badge = nativeChatNoteBadgePoint(mark, width, height, radius)
    context.beginPath()
    context.arc(badge.x, badge.y, radius, 0, Math.PI * 2)
    context.fillStyle = NATIVE_CHAT_NOTE_MARK_BLUE
    context.fill()
    context.lineWidth = Math.max(2, 2.5 * unit)
    context.strokeStyle = NATIVE_CHAT_NOTE_MARK_EDGE
    context.stroke()
    context.fillStyle = NATIVE_CHAT_NOTE_MARK_EDGE
    context.font = `600 ${Math.round(radius * 1.15)}px system-ui, sans-serif`
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.fillText(String(note.number), badge.x, badge.y + radius * 0.05)
  }
}
