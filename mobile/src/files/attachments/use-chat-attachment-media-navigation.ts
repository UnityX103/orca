import { useMemo, useState } from 'react'
import {
  parseMobileMediaSiblingsParam,
  type MobileFilePreviewRouteParams
} from '../preview/mobile-file-preview-route'
import { isSwipeableMobileMediaPath } from '../media/mobile-swipeable-media'
import type { MobileMediaSwipe } from '../media/presentation/mobile-media-swipe'

export function useChatAttachmentMediaNavigation(params: MobileFilePreviewRouteParams): {
  path: string
  effectiveParams: MobileFilePreviewRouteParams
  swipe: MobileMediaSwipe | null
  positionLabel: string | null
} {
  const initialPath = params.absolutePath ?? ''
  const siblings = useMemo(() => {
    const parsed = parseMobileMediaSiblingsParam(params.mediaSiblings).filter((candidate) =>
      isSwipeableMobileMediaPath(candidate)
    )
    return parsed.length > 1 && parsed.includes(initialPath) ? parsed : []
  }, [initialPath, params.mediaSiblings])
  const [activePath, setActivePath] = useState(initialPath)
  const path = siblings.length > 1 && siblings.includes(activePath) ? activePath : initialPath
  const activeIndex = siblings.indexOf(path)
  const effectiveParams = useMemo(
    () =>
      path === initialPath
        ? params
        : { ...params, absolutePath: path, name: undefined, videoChapters: undefined },
    [initialPath, params, path]
  )
  const nav = useMemo<{ swipe: MobileMediaSwipe; positionLabel: string } | null>(() => {
    if (siblings.length < 2 || activeIndex === -1) {
      return null
    }
    return {
      swipe: {
        onPrevious: activeIndex > 0 ? () => setActivePath(siblings[activeIndex - 1]!) : null,
        onNext:
          activeIndex < siblings.length - 1 ? () => setActivePath(siblings[activeIndex + 1]!) : null
      },
      positionLabel: `${activeIndex + 1} / ${siblings.length}`
    }
  }, [activeIndex, siblings])
  return {
    path,
    effectiveParams,
    swipe: nav?.swipe ?? null,
    positionLabel: nav?.positionLabel ?? null
  }
}
