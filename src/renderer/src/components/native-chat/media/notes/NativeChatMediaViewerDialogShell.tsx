import { useCallback, useRef, useState } from 'react'
import { DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useImagePreviewCloseShortcut } from '@/components/editor/viewer-viewport/use-image-preview-close-shortcut'
import {
  useNativeChatMediaViewerFocus,
  useNativeChatMediaViewerFocusSession
} from './use-native-chat-media-viewer-focus'

export type ViewerDialogActions = {
  focusMedia: () => void
  close: () => Promise<void>
  onEscapeKeyDown: (event: KeyboardEvent) => void
  onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void
}

export type ViewerDialogBodyState = {
  mediaKey: string
  actionsRef: React.RefObject<ViewerDialogActions | null>
  animateSwap: boolean
  frozenDockTop: number | null
  onFreezeDockTop: (top: number | null) => void
}

export function NativeChatMediaViewerDialogShell({
  title,
  mediaKey,
  copySrc,
  isVideo,
  onInteractOutside,
  onCloseAutoFocus,
  children
}: {
  title: string
  mediaKey: string
  copySrc?: string
  isVideo: boolean
  onCloseAutoFocus?: (event: Event) => void
  onInteractOutside?: React.ComponentProps<typeof DialogContent>['onInteractOutside']
  children: (state: ViewerDialogBodyState) => React.ReactNode
}): React.JSX.Element {
  const focusSession = useNativeChatMediaViewerFocusSession()
  const actionsRef = useRef<ViewerDialogActions | null>(null)
  // Video preview closes only via the top-right Close button (not accidental ⌘W, backdrop clicks, or Esc).
  const closeShortcutRef = useImagePreviewCloseShortcut(
    () => void actionsRef.current?.close(),
    true,
    isVideo
  )
  const [stepState, setStepState] = useState({ key: mediaKey, stepped: false })
  // Kept on the stationary shell so repeated Next/Previous clicks never shift the dock under the pointer.
  const [frozenDockTop, setFrozenDockTop] = useState<number | null>(null)
  if (stepState.key !== mediaKey) {
    setStepState({ key: mediaKey, stepped: true })
  }
  const focusMedia = useCallback(() => actionsRef.current?.focusMedia(), [])
  const focusHandlers = useNativeChatMediaViewerFocus(focusSession, focusMedia)

  return (
    <DialogContent
      ref={closeShortcutRef}
      aria-describedby={undefined}
      showCloseButton={false}
      surface="media-canvas"
      data-native-chat-copy-image-src={copySrc}
      {...focusHandlers}
      onCloseAutoFocus={onCloseAutoFocus ?? focusHandlers.onCloseAutoFocus}
      onInteractOutside={(event) => {
        onInteractOutside?.(event)
        if (!event.defaultPrevented) {
          event.preventDefault()
          if (!isVideo) {
            void actionsRef.current?.close()
          }
        }
      }}
      onEscapeKeyDown={(event) => actionsRef.current?.onEscapeKeyDown(event)}
      onKeyDown={(event) => actionsRef.current?.onKeyDown(event)}
    >
      <DialogTitle className="sr-only">{title}</DialogTitle>
      {children({
        mediaKey,
        actionsRef,
        animateSwap: stepState.stepped,
        frozenDockTop,
        onFreezeDockTop: setFrozenDockTop
      })}
    </DialogContent>
  )
}
