import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  WorktreePoolSelection,
  WorktreePoolView,
  WorktreeRecycleSettings
} from '../../../../../../shared/worktree/recycle/worktree-recycle-types'
import type { projectWorktreeRecycleActions } from './project-worktree-recycle-actions'

export function useRepositoryRecyclePool(
  repoId: string,
  actions: Pick<ReturnType<typeof projectWorktreeRecycleActions>, 'readPool'>,
  { enabled, idleLimit, cleanupOrder, externalPool }: WorktreeRecycleSettings,
  listenForLocalChanges: boolean,
  hostRevision?: boolean
) {
  const [pool, setPool] = useState<WorktreePoolView>()
  const [readFailed, setReadFailed] = useState(false)
  const [selected, setSelected] = useState<WorktreePoolSelection[]>([])
  const requestSequence = useRef(0)
  const mounted = useRef(false)
  const externalFence = externalPool
    ? `${externalPool.poolId}:${externalPool.enabled}:${externalPool.idleLimit}:${externalPool.cleanupOrder ?? ''}`
    : ''
  const readPool = useCallback(async (): Promise<void> => {
    if (!mounted.current) {
      return
    }
    const request = ++requestSequence.current
    try {
      const view = await actions.readPool()
      if (request === requestSequence.current) {
        setPool(view)
        setSelected(view.suggested)
        setReadFailed(false)
      }
    } catch (error) {
      if (request === requestSequence.current) {
        setReadFailed(true)
        throw error
      }
    }
  }, [actions])

  useEffect(() => {
    mounted.current = true
    setSelected([])
    const reload = () => {
      void readPool().catch(() => {})
    }
    reload()
    const unsubscribe = listenForLocalChanges
      ? window.api.worktrees.onChanged((change) => {
          if (change.repoId === repoId) {
            reload()
          }
        })
      : undefined
    return () => {
      mounted.current = false
      requestSequence.current += 1
      unsubscribe?.()
    }
    // A catalog refresh from the owning host can change the pool limit or eviction order.
  }, [
    repoId,
    readPool,
    listenForLocalChanges,
    enabled,
    idleLimit,
    cleanupOrder,
    externalFence,
    hostRevision
  ])

  return { pool, selected, setSelected, readPool, readFailed }
}
