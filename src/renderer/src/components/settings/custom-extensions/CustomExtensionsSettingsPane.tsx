import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { useTranslate } from '@/i18n/use-translate'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { SettingsNavigationRow } from '../form-controls/SettingsNavigationRow'
import {
  canShowCnbSettings,
  INTEGRATION_SETTING_TARGET_IDS
} from '../integrations/integrations-search'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { matchesSettingsSearch } from '../search/settings-search'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { getCustomExtensionsEntries } from './custom-extensions-search'
import { WorkspaceRecycleExtension } from './WorkspaceRecycleExtension'

export function CustomExtensionsSettingsPane({
  repos
}: {
  repos: readonly Repo[]
}): React.JSX.Element {
  const t = useTranslate()
  const query = useAppStoreKey('settingsSearchQuery')
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const setSettingsSearchQuery = appStoreActions.setSettingsSearchQuery
  const entries = getCustomExtensionsEntries(t, canShowCnbSettings(isWebClientLocation()))
  const showAll = !Object.values(entries).some(
    (entry) => entry && matchesSettingsSearch(query, entry)
  )

  return (
    <>
      {showAll || matchesSettingsSearch(query, entries.recycle) ? (
        <WorkspaceRecycleExtension repos={repos} entry={entries.recycle} />
      ) : null}
      {entries.cnb && (showAll || matchesSettingsSearch(query, entries.cnb)) ? (
        <SettingsGroup id={entries.cnb.targetSectionId}>
          <SettingsNavigationRow
            title={entries.cnb.title}
            description={entries.cnb.description}
            onClick={() => {
              setSettingsSearchQuery('')
              openSettingsTarget({
                pane: 'integrations',
                repoId: null,
                sectionId: INTEGRATION_SETTING_TARGET_IDS.cnb
              })
            }}
          />
        </SettingsGroup>
      ) : null}
      {showAll || matchesSettingsSearch(query, entries.stash) ? (
        <SettingsGroup id={entries.stash.targetSectionId}>
          <SettingsNavigationRow
            title={entries.stash.title}
            description={entries.stash.description}
            onClick={() => {
              setSettingsSearchQuery('')
              openSettingsTarget({ pane: 'shortcuts', repoId: null })
            }}
          />
        </SettingsGroup>
      ) : null}
    </>
  )
}
