import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatNativeChatNoteTime } from '../native-chat-media-notes'
import type { VideoChapter } from '../../../../../../../shared/native-chat/media-notes/native-chat-video-chapters'
import type { useNativeChatVideoNotes } from './use-native-chat-video-notes'

export function NativeChatVideoChapters({
  chapters,
  video,
  narrow,
  onSeek
}: {
  chapters: VideoChapter[]
  video: Pick<ReturnType<typeof useNativeChatVideoNotes>, 'player' | 'canMove'>
  narrow: boolean
  onSeek: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const current = chapters.findLastIndex((chapter) => chapter.time <= video.player.time)
  return (
    <aside
      className={cn(
        'absolute z-10 flex flex-col gap-1 rounded-xl border border-media-surface-border bg-media-surface p-2 text-media-paper-foreground shadow-floating backdrop-blur-md',
        narrow
          ? 'inset-x-3 bottom-3 max-h-[calc(54%-1.5rem)]'
          : 'top-12 right-3 max-h-[calc(100%-6rem)] w-60'
      )}
    >
      <h2 className="px-2 py-1 text-xs font-semibold">
        {t('components.native-chat.notes.chapters', 'Jump points')}
      </h2>
      <div className="scrollbar-sleek min-h-0 overflow-y-auto">
        {chapters.map((chapter, index) => (
          <button
            key={chapter.time}
            type="button"
            aria-current={current === index ? 'time' : undefined}
            className={cn(
              'flex w-full items-baseline justify-start gap-2 rounded-md px-2 py-2 text-left text-media-paper-foreground/85 hover:bg-media-surface-hover hover:text-media-paper-foreground focus-visible:outline-2 focus-visible:outline-media-note',
              current === index && 'bg-media-paper-foreground/10 text-media-paper-foreground'
            )}
            onClick={() => {
              if (video.canMove()) {
                video.player.seek(chapter.time)
                onSeek()
              }
            }}
          >
            <span className="shrink-0 text-xs tabular-nums">
              {formatNativeChatNoteTime(chapter.time, Number.isInteger(chapter.time) ? 0 : 3)}
            </span>
            <span className="min-w-0 text-sm wrap-anywhere">{chapter.label}</span>
          </button>
        ))}
      </div>
    </aside>
  )
}
