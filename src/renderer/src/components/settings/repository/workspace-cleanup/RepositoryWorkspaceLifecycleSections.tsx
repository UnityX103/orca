import type { ComponentProps } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { matchesSettingsSearch } from '../../search/settings-search'
import { RepositoryRecycleSection } from '../worktrees/RepositoryRecycleSection'
import {
  getRepositoryRecycleHost,
  getRepositoryRecycleSearchEntry
} from '../worktrees/repository-recycle-settings'
import { RepositoryWorkspaceCleanupSection } from './RepositoryWorkspaceCleanupSection'
import { getRepoHostIdentity } from '../../../../../../shared/repository/repo-host-identity'

export function RepositoryWorkspaceLifecycleSections(
  props: ComponentProps<typeof RepositoryWorkspaceCleanupSection>
): React.JSX.Element {
  const t = useTranslate()
  const query = useAppStoreKey('settingsSearchQuery')
  const { repo, forceVisible } = props
  const recycleHost = getRepositoryRecycleHost(repo)
  const recycleEntry = getRepositoryRecycleSearchEntry(t)
  return (
    <>
      <RepositoryWorkspaceCleanupSection {...props} />
      {recycleHost && (forceVisible || matchesSettingsSearch(query, recycleEntry)) ? (
        <RepositoryRecycleSection
          key={getRepoHostIdentity(repo)}
          repo={repo}
          host={recycleHost}
          searchEntry={recycleEntry}
        />
      ) : null}
    </>
  )
}
