import type { ComponentProps } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { matchesSettingsSearch } from '../../search/settings-search'
import { RepositoryRecycleSection } from '../worktrees/RepositoryRecycleSection'
import {
  getRepositoryRecycleHost,
  getRepositoryRecycleSearchEntry
} from '../worktrees/repository-recycle-settings'
import { RepositoryWorkspaceCleanupSection } from './RepositoryWorkspaceCleanupSection'

export function RepositoryWorkspaceLifecycleSections(
  props: ComponentProps<typeof RepositoryWorkspaceCleanupSection>
): React.JSX.Element {
  const t = useTranslate()
  const query = useAppStore((state) => state.settingsSearchQuery)
  const { repo, forceVisible } = props
  const recycleHost = getRepositoryRecycleHost(repo)
  const recycleEntry = getRepositoryRecycleSearchEntry(t)
  return (
    <>
      <RepositoryWorkspaceCleanupSection {...props} />
      {recycleHost && (forceVisible || matchesSettingsSearch(query, recycleEntry)) ? (
        <RepositoryRecycleSection repo={repo} host={recycleHost} searchEntry={recycleEntry} />
      ) : null}
    </>
  )
}
