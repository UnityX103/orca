import { useId, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import {
  resolveWindowsUpdateInstallMode,
  WINDOWS_UPDATE_INSTALL_MODES,
  type WindowsUpdateInstallMode
} from '../../../../../shared/updater/windows-update-install-mode'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import {
  getWindowsUpdateInstallModeDescription,
  getWindowsUpdateInstallModeLabel,
  getWindowsUpdateInstallModeSettingCopy
} from './windows-update-install-mode-copy'
import { getWindowsUpdateInstallModeSearchEntry } from './updates-search'

export function WindowsUpdateInstallModeSetting({
  forceVisible = false
}: {
  forceVisible?: boolean
} = {}): React.JSX.Element {
  const t = useTranslate()
  const mode = useAppStoreKey('settings', (settings) => resolveWindowsUpdateInstallMode(settings))
  const settingsLoaded = useAppStoreKey('settings', (settings) => settings !== null)
  const updateSettings = appStoreActions.updateSettingsOrThrow
  const labelId = useId()
  const descriptionId = useId()
  const [saving, setSaving] = useState(false)
  const { title, description } = getWindowsUpdateInstallModeSettingCopy(t)

  function selectMode(next: WindowsUpdateInstallMode): void {
    if (next === mode) {
      return
    }
    setSaving(true)
    void updateSettings({ windowsUpdateInstallMode: next })
      .catch(() => {
        toast.error(
          t('settings.windowsUpdateInstallMode.saveFailed', 'Could not save update install mode.')
        )
      })
      .finally(() => setSaving(false))
  }

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={getWindowsUpdateInstallModeSearchEntry().keywords}
      forceVisible={forceVisible}
    >
      <SettingsRow
        label={<span id={labelId}>{title}</span>}
        description={getWindowsUpdateInstallModeDescription(mode, t)}
        descriptionId={descriptionId}
        control={
          <SettingsSegmentedControl
            value={mode}
            onChange={selectMode}
            ariaLabelledBy={labelId}
            ariaDescribedBy={descriptionId}
            size="sm"
            options={WINDOWS_UPDATE_INSTALL_MODES.map((option) => ({
              value: option,
              label: getWindowsUpdateInstallModeLabel(option, t),
              disabled: !settingsLoaded || saving
            }))}
          />
        }
      />
    </SearchableSetting>
  )
}
