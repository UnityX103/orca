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
import type { WorktreeRecycleAvailability } from '../../../../../../shared/worktree/recycle/worktree-recycle-types'

export type RepositoryRecycleHost = Extract<ParsedExecutionHost, { kind: 'local' | 'runtime' }>

export function repositoryRecycleHostGateLabel(
  t: Translate,
  status: Pick<WorktreeRecycleAvailability, 'hostGate'> | null | undefined
): string {
  if (!status) {
    return status === undefined
      ? t('settings.customExtensions.recycle.checking', 'Checking status…')
      : t('settings.customExtensions.recycle.unknown', 'Status unavailable')
  }
  switch (status.hostGate) {
    case 'enabled':
      return t('settings.customExtensions.recycle.enabled', 'Enabled')
    case 'disabled':
      return t('settings.customExtensions.recycle.disabled', 'Off')
    case 'unsupported':
      return t('settings.customExtensions.recycle.unsupported', 'Unsupported for this checkout')
  }
}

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
      t('components.settings.repository.recycle.enabled', 'Reuse idle worktrees'),
      ...translateSearchKeyword('settings.customExtensions.recycle.keepPaths', 'Keep paths'),
      ...translateSearchKeyword('settings.customExtensions.recycle.cleanPaths', 'Clean paths'),
      ...translateSearchKeyword('settings.customExtensions.recycle.ruleMode', 'Recycle rule'),
      ...translateSearchKeyword(
        'components.settings.repository.recycle.limit',
        'Maximum idle checkouts'
      )
    ],
    targetSectionId: 'repository-workspace-recycle'
  }
}
