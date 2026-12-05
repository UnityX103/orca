import { Trans } from 'react-i18next'
import { useTranslate } from '@/i18n/use-translate'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { SettingsGroup } from '../../section-layout/SettingsGroup'

export function RecycleHostInstructions(): React.JSX.Element {
  return (
    <p className="text-muted-foreground">
      <Trans
        i18nKey="settings.customExtensions.recycle.hostInstructions"
        defaults="For native Windows or macOS Git projects, set <code>ORCA_EXPERIMENTAL_WORKTREE_RECYCLE=1</code> in the environment that starts Orca or the Orca server on the project's execution host, then restart that process."
        components={{ code: <code className="break-all font-mono" /> }}
      />
    </p>
  )
}

export function UnavailableRepositoryRecycleGroup({
  entry,
  state
}: {
  entry: SettingsSearchEntry
  state: 'unknown' | 'unavailable' | 'checking'
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <SettingsGroup id={entry.targetSectionId} title={entry.title} description={entry.description}>
      <div data-settings-row="" role="status" className="space-y-2 py-3 text-settings-detail">
        <p>
          {state === 'unknown'
            ? t('settings.customExtensions.recycle.unknown', 'Status unavailable')
            : state === 'unavailable'
              ? t(
                  'settings.customExtensions.recycle.controlsUnavailable',
                  'Recycling controls are unavailable for this project on its execution host.'
                )
              : t('settings.customExtensions.recycle.checking', 'Checking status…')}
        </p>
        {state !== 'checking' ? <RecycleHostInstructions /> : null}
      </div>
    </SettingsGroup>
  )
}

export function RepositoryRecycleNotice({
  available,
  readOnly
}: {
  available: boolean
  readOnly: boolean
}) {
  const t = useTranslate()
  return !available || readOnly ? (
    <div data-settings-row="" className="space-y-2 py-3 text-settings-detail">
      {!available ? <RecycleHostInstructions /> : null}
      {readOnly ? (
        <p>
          {t(
            'settings.customExtensions.recycle.readOnly',
            'To change these project settings, open Orca on the execution host.'
          )}
        </p>
      ) : null}
    </div>
  ) : null
}
