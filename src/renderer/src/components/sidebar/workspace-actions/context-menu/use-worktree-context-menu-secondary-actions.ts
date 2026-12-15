import { useCallback, useEffect, useRef } from 'react'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'
import type { useAppStore } from '@/store'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { unnestWorktrees } from '../parenting/worktree-unnest'
import { shouldSuppressContextMenuFollowUpClick } from './worktree-context-menu-policy'

export function useWorktreeContextMenuLifecycle(args: {
  menuOpen: boolean
  hasOpenOverlay: boolean
  hasPendingOverlay: () => boolean
  setMenuOpenState: (open: boolean) => void
  onLifecycleComplete?: () => void
}): void {
  const { menuOpen, hasOpenOverlay, hasPendingOverlay, setMenuOpenState, onLifecycleComplete } =
    args
  const lifecycleStartedRef = useRef(false)
  useEffect(() => {
    if (!onLifecycleComplete) {
      return
    }
    if (menuOpen) {
      lifecycleStartedRef.current = true
    }
    if (!lifecycleStartedRef.current || menuOpen || hasOpenOverlay || hasPendingOverlay()) {
      return
    }
    const timer = window.setTimeout(() => {
      if (hasPendingOverlay()) {
        return
      }
      lifecycleStartedRef.current = false
      onLifecycleComplete()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [hasOpenOverlay, hasPendingOverlay, menuOpen, onLifecycleComplete])

  useEffect(() => {
    if (!menuOpen) {
      return
    }
    const closeMenu = (): void => setMenuOpenState(false)
    window.addEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
    return () => window.removeEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
  }, [menuOpen, setMenuOpenState])
}

export function useWorktreeContextMenuSecondaryActions(args: {
  activeContextWorktrees: readonly Worktree[]
  contextMenuOpenedAtRef: React.MutableRefObject<number | null>
  updateWorktreeLineage: ReturnType<typeof useAppStore.getState>['updateWorktreeLineage']
}) {
  const handleRemoveParentLink = useCallback(() => {
    void unnestWorktrees(args.activeContextWorktrees, args.updateWorktreeLineage)
  }, [args])
  const suppressOpeningPointerEvent = useCallback(
    (event: React.SyntheticEvent) => {
      const openedAt = args.contextMenuOpenedAtRef.current
      if (openedAt == null || !shouldSuppressContextMenuFollowUpClick(openedAt, Date.now())) {
        if (openedAt != null) {
          args.contextMenuOpenedAtRef.current = null
        }
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (event.type === 'click') {
        args.contextMenuOpenedAtRef.current = null
      }
    },
    [args]
  )
  return { handleRemoveParentLink, suppressOpeningPointerEvent }
}
