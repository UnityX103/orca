import { useCallback, useRef, useState } from 'react'
import { DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useImagePreviewCloseShortcut } from '@/components/editor/viewer-viewport/use-image-preview-close-shortcut'
import { useNativeChatImageFrame } from '../images/native-chat-image-original'
import type { NativeChatMediaViewerProps, ViewerActions } from './native-chat-media-viewer-props'
import {
  useNativeChatMediaViewerFocus,
  useNativeChatMediaViewerFocusSession
} from './use-native-chat-media-viewer-focus'

export type ViewerDialogActions = ViewerActions

export type ViewerDialogBodyState = {
  mediaKey: string
  actionsRef: React.RefObject<ViewerDialogActions | null>
  picture: ReturnType<typeof useNativeChatImageFrame>
  frozenDockTop: number | null
  onFreezeDockTop: (top: number | null) => void
}

export function NativeChatMediaViewerDialogShell({
  props,
  mediaKey,
  isVideo,
  children
}: {
  props: NativeChatMediaViewerProps
  mediaKey: string
  isVideo: boolean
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
  const picture = useNativeChatImageFrame(mediaKey, props)
  // Kept on the stationary shell so repeated Next/Previous clicks never shift the dock under the pointer.
  const [frozenDockTop, setFrozenDockTop] = useState<number | null>(null)
  const focusMedia = useCallback(() => actionsRef.current?.focusMedia(), [])
  const focusHandlers = useNativeChatMediaViewerFocus(focusSession, focusMedia)

  return (
    <DialogContent
      ref={closeShortcutRef}
      aria-describedby={undefined}
      showCloseButton={false}
      surface="media-canvas"
      data-native-chat-copy-image-src={picture.copySrc}
      {...focusHandlers}
      onCloseAutoFocus={props.onCloseAutoFocus ?? focusHandlers.onCloseAutoFocus}
      onInteractOutside={(event) => {
        props.onInteractOutside?.(event)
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
      <DialogTitle className="sr-only">{props.title}</DialogTitle>
      {children({
        mediaKey,
        actionsRef,
        picture,
        frozenDockTop,
        onFreezeDockTop: setFrozenDockTop
      })}
    </DialogContent>
  )
}
