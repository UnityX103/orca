import {
  getRepoExecutionHostId,
  parseRoutableExecutionHostId,
  type ParsedExecutionHost
} from '../../../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { searchKeywordTranslator } from '../../search/settings-search-keywords'

export type RepositoryRecycleHost = Extract<ParsedExecutionHost, { kind: 'local' | 'runtime' }>

export function getRepositoryRecycleHost(repo: Repo): RepositoryRecycleHost | null {
  if (isFolderRepo(repo) || repo.connectionId) {
    return null
  }
  const host = parseRoutableExecutionHostId(getRepoExecutionHostId(repo))
  return host?.kind === 'local' || host?.kind === 'runtime' ? host : null
}

export function getRepositoryRecycleSearchEntry(t: Translate): SettingsSearchEntry {
  const translateSearchKeyword = searchKeywordTranslator(t)
  return {
    title: t('components.settings.repository.recycle.title', 'Workspace recycling'),
    description: t(
      'components.settings.repository.recycle.description',
      'Keep selected caches in idle checkouts on this host. Reusing a checkout starts a new workspace and branch.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'components.settings.repository.recycle.keywordRecycle',
        'recycle',
        {
          aliases: ['recycling', '回收']
        }
      ),
      ...translateSearchKeyword('components.settings.repository.recycle.keywordReuse', 'reuse', {
        aliases: ['复用']
      }),
      ...translateSearchKeyword('components.settings.repository.recycle.keywordCache', 'cache', {
        aliases: ['缓存']
      }),
      t('components.settings.repository.recycle.enabled', 'Reuse idle worktrees')
    ],
    targetSectionId: 'repository-workspace-recycle'
  }
}
