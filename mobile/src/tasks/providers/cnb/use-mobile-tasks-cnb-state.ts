import { useState } from 'react'
import type { TaskItem } from '../../mobile-tasks-project-workspace-types'
import type { CnbTaskKind, CnbTaskPreset } from '../../mobile-tasks-view-state-types'

export function useMobileTasksCnbState() {
  const [cnbKind, setCnbKind] = useState<CnbTaskKind>('issues')
  const [cnbPreset, setCnbPreset] = useState<CnbTaskPreset>('open')
  const [cnbViewerUsername, setCnbViewerUsername] = useState<string | null>(null)
  const [cnbPages, setCnbPages] = useState<Array<Extract<TaskItem, { provider: 'cnb' }>[]>>([])
  const [cnbHasMore, setCnbHasMore] = useState(false)
  const [cnbPaginationLoading, setCnbPaginationLoading] = useState(false)
  return {
    cnbKind,
    setCnbKind,
    cnbPreset,
    setCnbPreset,
    cnbViewerUsername,
    setCnbViewerUsername,
    cnbPages,
    setCnbPages,
    cnbHasMore,
    setCnbHasMore,
    cnbPaginationLoading,
    setCnbPaginationLoading
  }
}
