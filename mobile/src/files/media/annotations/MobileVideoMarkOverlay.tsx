import { useRef, useState } from 'react'
import {
  moveNativeChatNoteMark,
  nativeChatNoteMarkFromDrag,
  type NativeChatMediaNote,
  type NativeChatNoteMark
} from '../../../../../src/shared/native-chat/media-notes/media-notes-model'
import {
  NATIVE_CHAT_NOTE_MARK_BLUE,
  NATIVE_CHAT_NOTE_MARK_EDGE,
  NATIVE_CHAT_NOTE_MARK_FILL
} from '../../../../../src/shared/native-chat/media-notes/media-notes-draw-marks'
import type { ContainedRect } from './mobile-video-notes-state'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'

type Point = { x: number; y: number }

const DRAG_THRESHOLD_PX = 10

export function MobileVideoMarkOverlay({
  rect,
  notes,
  pending,
  selectedId,
  disabled = false,
  onPlace,
  onSelect,
  onMove
}: {
  rect: ContainedRect
  notes: readonly NativeChatMediaNote[]
  pending: NativeChatMediaNote | null
  selectedId: string | null
  disabled?: boolean
  onPlace: (mark: NativeChatNoteMark) => void
  onSelect: (id: string) => void
  onMove: (id: string, mark: NativeChatNoteMark) => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const layerRef = useRef<HTMLDivElement | null>(null)
  const drawDragRef = useRef<{ pointerId: number; start: Point; startPx: Point } | null>(null)
  const moveDragRef = useRef<{
    pointerId: number
    note: NativeChatMediaNote
    start: Point
    startPx: Point
    moved: boolean
  } | null>(null)
  const [ghost, setGhost] = useState<NativeChatNoteMark | null>(null)
  const [dragging, setDragging] = useState<{ id: string; mark: NativeChatNoteMark } | null>(null)

  const toRelative = (clientX: number, clientY: number): Point => {
    const box = layerRef.current?.getBoundingClientRect()
    if (!box || box.width <= 0 || box.height <= 0) {
      return { x: 0.5, y: 0.5 }
    }
    return {
      x: Math.min(1, Math.max(0, (clientX - box.left) / box.width)),
      y: Math.min(1, Math.max(0, (clientY - box.top) / box.height))
    }
  }

  const minBoxRel = (): number => {
    const width = layerRef.current?.getBoundingClientRect().width ?? 1
    return DRAG_THRESHOLD_PX / Math.max(1, width)
  }

  const all = pending ? [...notes, pending] : notes

  return (
    <div
      ref={layerRef}
      data-mobile-video-mark-layer=""
      style={{
        position: 'absolute',
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        touchAction: 'none',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        cursor: disabled ? 'default' : 'crosshair',
        zIndex: 5
      }}
      onPointerDown={(event) => {
        if (disabled || event.target !== layerRef.current || drawDragRef.current) {
          return
        }
        event.stopPropagation()
        event.currentTarget.setPointerCapture?.(event.pointerId)
        drawDragRef.current = {
          pointerId: event.pointerId,
          start: toRelative(event.clientX, event.clientY),
          startPx: { x: event.clientX, y: event.clientY }
        }
      }}
      onPointerMove={(event) => {
        const drag = drawDragRef.current
        if (!drag || drag.pointerId !== event.pointerId) {
          return
        }
        event.stopPropagation()
        if (
          Math.hypot(event.clientX - drag.startPx.x, event.clientY - drag.startPx.y) >=
          DRAG_THRESHOLD_PX
        ) {
          setGhost(
            nativeChatNoteMarkFromDrag(
              drag.start,
              toRelative(event.clientX, event.clientY),
              minBoxRel()
            )
          )
        }
      }}
      onPointerUp={(event) => {
        const drag = drawDragRef.current
        if (!drag || drag.pointerId !== event.pointerId) {
          return
        }
        event.stopPropagation()
        drawDragRef.current = null
        setGhost(null)
        const dist = Math.hypot(event.clientX - drag.startPx.x, event.clientY - drag.startPx.y)
        const mark =
          dist < DRAG_THRESHOLD_PX
            ? ({ kind: 'pin', x: drag.start.x, y: drag.start.y } as const)
            : nativeChatNoteMarkFromDrag(
                drag.start,
                toRelative(event.clientX, event.clientY),
                minBoxRel()
              )
        onPlace(mark)
      }}
      onPointerCancel={() => {
        drawDragRef.current = null
        setGhost(null)
      }}
    >
      {all.map((note) => {
        const activeMark = dragging?.id === note.id ? dragging.mark : note.mark
        const isSelected = note.id === selectedId
        const isPending = note === pending
        const handleMarkPointerDown = (event: React.PointerEvent<HTMLButtonElement>): void => {
          event.stopPropagation()
          if (disabled) {
            return
          }
          event.currentTarget.setPointerCapture?.(event.pointerId)
          moveDragRef.current = {
            pointerId: event.pointerId,
            note,
            start: toRelative(event.clientX, event.clientY),
            startPx: { x: event.clientX, y: event.clientY },
            moved: false
          }
        }
        const handleMarkPointerMove = (event: React.PointerEvent<HTMLButtonElement>): void => {
          const drag = moveDragRef.current
          if (!drag || drag.pointerId !== event.pointerId || drag.note.id !== note.id) {
            return
          }
          event.stopPropagation()
          if (
            !drag.moved &&
            Math.hypot(event.clientX - drag.startPx.x, event.clientY - drag.startPx.y) <
              DRAG_THRESHOLD_PX
          ) {
            return
          }
          drag.moved = true
          const pt = toRelative(event.clientX, event.clientY)
          setDragging({
            id: note.id,
            mark: moveNativeChatNoteMark(drag.note.mark, pt.x - drag.start.x, pt.y - drag.start.y)
          })
        }
        const handleMarkPointerUp = (event: React.PointerEvent<HTMLButtonElement>): void => {
          const drag = moveDragRef.current
          if (!drag || drag.pointerId !== event.pointerId || drag.note.id !== note.id) {
            return
          }
          event.stopPropagation()
          moveDragRef.current = null
          setDragging(null)
          if (drag.moved) {
            const pt = toRelative(event.clientX, event.clientY)
            onMove(
              note.id,
              moveNativeChatNoteMark(drag.note.mark, pt.x - drag.start.x, pt.y - drag.start.y)
            )
          } else {
            onSelect(note.id)
          }
        }
        const handleMarkPointerCancel = (): void => {
          if (moveDragRef.current?.note.id === note.id) {
            moveDragRef.current = null
            setDragging(null)
          }
        }

        const badgeStyle: React.CSSProperties = {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 24,
          height: 24,
          borderRadius: 999,
          backgroundColor: NATIVE_CHAT_NOTE_MARK_BLUE,
          color: NATIVE_CHAT_NOTE_MARK_EDGE,
          border: `2px solid ${NATIVE_CHAT_NOTE_MARK_EDGE}`,
          boxShadow: isSelected
            ? '0 0 0 3px rgba(50, 118, 242, 0.55)'
            : '0 1px 4px rgba(0, 0, 0, 0.45)',
          fontSize: 12,
          fontWeight: 700,
          lineHeight: '1',
          padding: 0,
          opacity: isPending ? 0.92 : 1
        }

        if (activeMark.kind === 'box') {
          return (
            <button
              key={note.id}
              type="button"
              aria-label={t('files.videoAnnotate.noteBadgeLabel', 'Note {{number}}', {
                number: note.number
              })}
              onPointerDown={handleMarkPointerDown}
              onPointerMove={handleMarkPointerMove}
              onPointerUp={handleMarkPointerUp}
              onPointerCancel={handleMarkPointerCancel}
              style={{
                position: 'absolute',
                left: `${activeMark.x * 100}%`,
                top: `${activeMark.y * 100}%`,
                width: `${activeMark.width * 100}%`,
                height: `${activeMark.height * 100}%`,
                border: `2px solid ${NATIVE_CHAT_NOTE_MARK_BLUE}`,
                backgroundColor: NATIVE_CHAT_NOTE_MARK_FILL,
                boxShadow: isSelected
                  ? 'inset 0 0 0 1px #ffffff, 0 0 0 2px rgba(50,118,242,0.55)'
                  : 'inset 0 0 0 1px #ffffff',
                borderRadius: 4,
                padding: 0,
                touchAction: 'none',
                cursor: 'grab'
              }}
            >
              <span
                aria-hidden
                style={{
                  ...badgeStyle,
                  position: 'absolute',
                  top: -12,
                  left: -12
                }}
              >
                {note.number}
              </span>
            </button>
          )
        }

        return (
          <button
            key={note.id}
            type="button"
            aria-label={t('files.videoAnnotate.noteBadgeLabel', 'Note {{number}}', {
              number: note.number
            })}
            onPointerDown={handleMarkPointerDown}
            onPointerMove={handleMarkPointerMove}
            onPointerUp={handleMarkPointerUp}
            onPointerCancel={handleMarkPointerCancel}
            style={{
              ...badgeStyle,
              position: 'absolute',
              left: `${activeMark.x * 100}%`,
              top: `${activeMark.y * 100}%`,
              transform: 'translate(-15%, -110%)',
              borderBottomLeftRadius: 3,
              touchAction: 'none',
              cursor: 'grab'
            }}
          >
            {note.number}
          </button>
        )
      })}
      {ghost?.kind === 'box' ? (
        <div
          aria-hidden
          style={{
            position: 'absolute',
            left: `${ghost.x * 100}%`,
            top: `${ghost.y * 100}%`,
            width: `${ghost.width * 100}%`,
            height: `${ghost.height * 100}%`,
            border: `2px dashed ${NATIVE_CHAT_NOTE_MARK_EDGE}`,
            backgroundColor: NATIVE_CHAT_NOTE_MARK_FILL,
            pointerEvents: 'none',
            borderRadius: 4
          }}
        />
      ) : null}
    </div>
  )
}
