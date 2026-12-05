import type { ComponentProps } from 'react'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store'
import { RepositoryRecycleSection } from '../worktrees/RepositoryRecycleSection'
import { RepositoryWorkspaceCleanupSection } from './RepositoryWorkspaceCleanupSection'

export function RepositoryWorkspaceLifecycleSections(
  props: ComponentProps<typeof RepositoryWorkspaceCleanupSection>
): React.JSX.Element {
  const query = useAppStore((state) => state.settingsSearchQuery)
  const { repo, forceVisible } = props
  return (
    <>
      <RepositoryWorkspaceCleanupSection {...props} />
      {!isFolderRepo(repo) &&
      getRepoExecutionHostId(repo) === 'local' &&
      (forceVisible || !query || /recycl|reuse|cache/i.test(query)) ? (
        <RepositoryRecycleSection repo={repo} />
      ) : null}
    </>
  )
}
