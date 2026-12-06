import type { Translate } from '@/i18n/use-translate'
import { getRepositoryRecycleSearchEntry } from '../repository/worktrees/repository-recycle-settings'
import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywordTranslator } from '../search/settings-search-keywords'

export const CUSTOM_EXTENSIONS_PANE = 'custom-extensions'

export function getCustomExtensionsCopy(t: Translate) {
  return {
    title: t('settings.customExtensions.title', 'Custom Extensions'),
    description: t(
      'settings.customExtensions.description',
      'Features included in this custom build of Orca.'
    )
  }
}

export function getCustomExtensionsEntries(t: Translate, includeCnb: boolean) {
  const translateSearchKeyword = searchKeywordTranslator(t)
  const recycle = getRepositoryRecycleSearchEntry(t)
  return {
    recycle: {
      ...recycle,
      keywords: [
        ...(recycle.keywords ?? []),
        t('settings.customExtensions.recycle.computerSwitch', 'Enable recycling on this computer'),
        t('components.settings.repository.recycle.limit', 'Maximum idle checkouts'),
        t('settings.customExtensions.recycle.keepPaths', 'Keep paths'),
        t('settings.customExtensions.recycle.cleanPaths', 'Clean paths'),
        t('settings.customExtensions.recycle.ruleMode', 'Recycle rule')
      ],
      targetSectionId: 'custom-extensions-recycle'
    },
    cnb: includeCnb
      ? {
          title: t('settings.customExtensions.cnb.title', 'CNB tasks and pull requests'),
          description: t(
            'settings.customExtensions.cnb.description',
            'Connect CNB to browse issues, manage pull requests, and see build status.'
          ),
          keywords: [
            ...translateSearchKeyword('cnb.integration.keyword', 'CNB'),
            ...translateSearchKeyword('cnb.integration.hostname', 'cnb.cool')
          ],
          targetSectionId: 'custom-extensions-cnb'
        }
      : undefined,
    stash: {
      title: t('settings.customExtensions.stash.title', 'Chat draft stash'),
      description: t(
        'settings.customExtensions.stash.description',
        'Stash and restore unsent drafts in native chat. You can customize the “Stash or restore prompt” keyboard shortcut.'
      ),
      keywords: [
        ...translateSearchKeyword('settings.customExtensions.stash.keywordStash', 'stash', {
          aliases: ['暂存']
        }),
        ...translateSearchKeyword('settings.customExtensions.stash.keywordDraft', 'draft', {
          aliases: ['草稿']
        })
      ],
      targetSectionId: 'custom-extensions-stash'
    }
  } satisfies Record<string, SettingsSearchEntry | undefined>
}
