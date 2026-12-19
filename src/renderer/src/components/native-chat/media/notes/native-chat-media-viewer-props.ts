import type { DialogContent } from '@/components/ui/dialog'
import type { NativeChatMediaNote, NativeChatNotesSource } from './native-chat-media-notes'
import type { NativeChatImageSet } from './native-chat-image-notes'
import type { VideoChapter } from '../../../../../../shared/native-chat/media-notes/native-chat-video-chapters'

export type NativeChatMediaViewerProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  src: string | null
  validatedSrc?: string
  /** View-only while the saved original is unavailable or still decoding. */
  validatedPreviewSrc?: string
  /** Last full original while its own file is being reread. Only existing notes can use it. */
  refreshingSrc?: string
  /** Stable across rereads, distinct across image owners. */
  imageKey?: string
  imageFailed?: boolean
  onRetryImage?: () => void
  onImageRejected?: () => void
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

export type ViewerActions = {
  focusMedia: () => void
  close: () => Promise<void>
  onEscapeKeyDown: (event: KeyboardEvent) => void
  onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void
}
