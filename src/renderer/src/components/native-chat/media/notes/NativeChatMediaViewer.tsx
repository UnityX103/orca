import { Dialog } from '@/components/ui/dialog'
import type { NativeChatMediaViewerProps } from './native-chat-media-viewer-props'
import { NativeChatMediaViewerDialogShell } from './NativeChatMediaViewerDialogShell'
import { NativeChatMediaViewerBody } from './NativeChatMediaViewerBody'

export type { NativeChatMediaViewerProps } from './native-chat-media-viewer-props'

/** Full-window image viewer with notes: Annotate, numbered pins and boxes, and a Notes panel. */
export function NativeChatMediaViewer(props: NativeChatMediaViewerProps): React.JSX.Element {
  const mediaKey =
    props.imageSet?.keys[props.imageSet.index] ??
    props.imageKey ??
    props.source.path ??
    props.source.url ??
    props.title
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {props.open ? (
        <NativeChatMediaViewerDialogShell
          props={props}
          mediaKey={mediaKey}
          isVideo={props.kind === 'video'}
        >
          {({ actionsRef, picture, frozenDockTop, onFreezeDockTop }) => (
            <NativeChatMediaViewerBody
              key={props.imageSet ? 'image-set' : mediaKey}
              {...props}
              actionsRef={actionsRef}
              picture={picture}
              frozenDockTop={frozenDockTop}
              onFreezeDockTop={onFreezeDockTop}
            />
          )}
        </NativeChatMediaViewerDialogShell>
      ) : null}
    </Dialog>
  )
}
