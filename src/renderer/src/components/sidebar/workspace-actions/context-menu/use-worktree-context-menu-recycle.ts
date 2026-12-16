import { useCallback } from 'react'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  useWorkspaceRecycleAction,
  type RecycleBlockReason
} from '../../../settings/repository/worktrees/use-workspace-recycle-action'

export type { RecycleBlockReason }

export function useWorktreeContextMenuRecycle(args: {
  menuOpen: boolean
  isMultiContext: boolean
  folderWorkspaceId: string | null
  repo: Repo | null | undefined
  worktree: Worktree
  setMenuOpenState: (open: boolean) => void
}) {
  const { menuOpen, isMultiContext, folderWorkspaceId, repo, worktree, setMenuOpenState } = args
  const onBeforeAction = useCallback(() => {
    setMenuOpenState(false)
  }, [setMenuOpenState])
  const { showRecycleAction, ...rest } = useWorkspaceRecycleAction({
    active: menuOpen,
    disabled: isMultiContext || Boolean(folderWorkspaceId),
    repo,
    worktree,
    onBeforeAction
  })
  return {
    showRecycleMenuItem: showRecycleAction,
    ...rest
  }
}
