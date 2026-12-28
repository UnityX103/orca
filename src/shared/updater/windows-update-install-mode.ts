export const WINDOWS_UPDATE_INSTALL_MODES = ['interactive', 'silent'] as const

export type WindowsUpdateInstallMode = (typeof WINDOWS_UPDATE_INSTALL_MODES)[number]

export const DEFAULT_WINDOWS_UPDATE_INSTALL_MODE: WindowsUpdateInstallMode = 'interactive'

export function isWindowsUpdateInstallMode(value: unknown): value is WindowsUpdateInstallMode {
  return value === 'interactive' || value === 'silent'
}

export function normalizeWindowsUpdateInstallMode(value: unknown): WindowsUpdateInstallMode {
  return isWindowsUpdateInstallMode(value) ? value : DEFAULT_WINDOWS_UPDATE_INSTALL_MODE
}

export function resolveWindowsUpdateInstallMode(
  settings?: { windowsUpdateInstallMode?: unknown } | null
): WindowsUpdateInstallMode {
  return normalizeWindowsUpdateInstallMode(settings?.windowsUpdateInstallMode)
}
