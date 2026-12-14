import type React from 'react'
import {
  hasMobileMediaSwipe,
  useMobileHorizontalSwipe,
  type MobileMediaSwipe
} from './mobile-media-swipe'

type Props = {
  swipe?: MobileMediaSwipe | null
  guardVideoControls?: boolean
  children: React.ReactNode
}

/** Web-safe stage wrapper that adds horizontal swipe switching around video/loading/error media views. */
export function MobileMediaSwipeStage({
  swipe,
  guardVideoControls = false,
  children
}: Props): React.JSX.Element {
  if (!hasMobileMediaSwipe(swipe)) {
    return <>{children}</>
  }
  return (
    <ActiveMediaSwipeStage swipe={swipe!} guardVideoControls={guardVideoControls}>
      {children}
    </ActiveMediaSwipeStage>
  )
}

function ActiveMediaSwipeStage({
  swipe,
  guardVideoControls,
  children
}: {
  swipe: MobileMediaSwipe
  guardVideoControls: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const { handlers, offsetX, dragging, ownerAttribute } = useMobileHorizontalSwipe(swipe, {
    guardVideoControls
  })
  return (
    <div
      {...ownerAttribute}
      {...handlers}
      style={{
        display: 'flex',
        flex: 1,
        width: '100%',
        height: '100%',
        minHeight: 0,
        position: 'relative',
        overflow: 'hidden',
        touchAction: 'pan-y',
        userSelect: dragging ? 'none' : undefined
      }}
    >
      <div
        style={{
          display: 'flex',
          flex: 1,
          width: '100%',
          height: '100%',
          minHeight: 0,
          transform: offsetX !== 0 ? `translateX(${offsetX}px)` : undefined
        }}
      >
        {children}
      </div>
    </div>
  )
}
