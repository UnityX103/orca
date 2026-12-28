import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { WindowsUpdateInstallMode } from '../../../../../shared/updater/windows-update-install-mode'

export function getWindowsUpdateInstallModeSettingCopy(t: Translate = translate) {
  return {
    title: t('settings.windowsUpdateInstallMode.title', 'Update install mode'),
    description: t(
      'settings.windowsUpdateInstallMode.description',
      'Choose whether restarting to update shows the Windows installer progress window or runs silently in the background.'
    )
  }
}

export function getWindowsUpdateInstallModeLabel(
  mode: WindowsUpdateInstallMode,
  t: Translate = translate
): string {
  switch (mode) {
    case 'interactive':
      return t('settings.windowsUpdateInstallMode.modeInteractive', 'Show progress')
    case 'silent':
      return t('settings.windowsUpdateInstallMode.modeSilent', 'Silent')
  }
}

export function getWindowsUpdateInstallModeDescription(
  mode: WindowsUpdateInstallMode,
  t: Translate = translate
): string {
  switch (mode) {
    case 'interactive':
      return t(
        'settings.windowsUpdateInstallMode.modeInteractiveDescription',
        'Shows the installer window with step-by-step progress when restarting to update.'
      )
    case 'silent':
      return t(
        'settings.windowsUpdateInstallMode.modeSilentDescription',
        'Installs updates silently in the background when restarting, then reopens Orca.'
      )
  }
}
