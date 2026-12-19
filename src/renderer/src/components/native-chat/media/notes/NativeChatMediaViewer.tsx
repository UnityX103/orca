import { Dialog, type DialogContent } from '@/components/ui/dialog'
import type { NativeChatMediaNote, NativeChatNotesSource } from './native-chat-media-notes'
import type { NativeChatImageSet } from './native-chat-image-notes'
import type { VideoChapter } from '../../../../../../shared/native-chat/media-notes/native-chat-video-chapters'
import { NativeChatMediaViewerDialogShell } from './NativeChatMediaViewerDialogShell'
import { NativeChatMediaViewerBody } from './NativeChatMediaViewerBody'

export type NativeChatMediaViewerProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  src: string | null
  title: string
  source: NativeChatNotesSource
  opener: React.RefObject<Element | null>
  initialNotes?: readonly NativeChatMediaNote[]
  offset?: number
  fallback?: React.ReactNode
  annotatable?: boolean
  annotateHidden?: boolean
  startAnnotating?: boolean
  onInteractOutside?: React.ComponentProps<typeof DialogContent>['onInteractOutside']
  copySrc?: string
  onPrevious?: (() => void) | null
  imageSet?: NativeChatImageSet
  onCloseAutoFocus?: (event: Event) => void
  position?: { index: number; count: number }
  onNext?: (() => void) | null
  chapters?: VideoChapter[]
  /** A video: played under its frame, with each note on the frame it was made on. */
  kind?: 'image' | 'video'
  /** A video opened from a link: its editor tab, reached through Close so no note is dropped. */
  onOpenInEditor?: () => void
}

/** Full-window image viewer with notes: Annotate, numbered pins and boxes, and a Notes panel. */
export function NativeChatMediaViewer(props: NativeChatMediaViewerProps): React.JSX.Element {
  const mediaKey =
    props.imageSet?.keys[props.imageSet.index] ??
    props.source.path ??
    props.source.url ??
    props.title
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {props.open ? (
        <NativeChatMediaViewerDialogShell
          title={props.title}
          mediaKey={mediaKey}
          copySrc={props.copySrc}
          isVideo={props.kind === 'video'}
          onInteractOutside={props.onInteractOutside}
          onCloseAutoFocus={props.onCloseAutoFocus}
        >
          {({ actionsRef, animateSwap, frozenDockTop, onFreezeDockTop }) => (
            <NativeChatMediaViewerBody
              key={props.imageSet ? 'image-set' : mediaKey}
              {...props}
              actionsRef={actionsRef}
              animateSwap={animateSwap}
              frozenDockTop={frozenDockTop}
              onFreezeDockTop={onFreezeDockTop}
            />
          )}
        </NativeChatMediaViewerDialogShell>
      ) : null}
    </Dialog>
  )
}
