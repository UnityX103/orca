import { useEffect, useState } from 'react'
import type {
  WorktreePoolSelection,
  WorktreePoolView
} from '../../../../../../shared/worktree/recycle/worktree-recycle-types'
import type { projectWorktreeRecycleActions } from './project-worktree-recycle-actions'

export function useRepositoryRecyclePool(
  repoId: string,
  actions: Pick<ReturnType<typeof projectWorktreeRecycleActions>, 'readPool'>
) {
  const [pool, setPool] = useState<WorktreePoolView>()
  const [readFailed, setReadFailed] = useState(false)
  const [selected, setSelected] = useState<WorktreePoolSelection[]>([])
  const readPool = async (): Promise<void> => {
    const view = await actions.readPool()
    setPool(view)
    setSelected(view.suggested)
  }

  useEffect(() => {
    let subscribed = true
    const reload = () => {
      void actions.readPool().then(
        (view) => {
          if (subscribed) {
            setPool(view)
            setSelected(view.suggested)
            setReadFailed(false)
          }
        },
        () => {
          if (subscribed) {
            setReadFailed(true)
          }
        }
      )
    }
    reload()
    const unsubscribe = window.api.worktrees.onChanged((change) => {
      if (change.repoId === repoId) {
        reload()
      }
    })
    return () => {
      subscribed = false
      unsubscribe()
    }
  }, [repoId, actions])

  return { pool, setPool, selected, setSelected, readPool, readFailed }
}
