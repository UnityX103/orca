import { describe, expect, it } from 'vitest'
import {
  DEFAULT_WINDOWS_UPDATE_INSTALL_MODE,
  normalizeWindowsUpdateInstallMode,
  resolveWindowsUpdateInstallMode
} from '../../../shared/updater/windows-update-install-mode'
import {
  buildSOrcaWindowsInstallerArgs,
  shouldRunSOrcaWindowsInstallerSilently
} from './sorca-windows-update-package'

describe('SOrca Windows installer launch mode', () => {
  it('defaults Windows update install mode to non-silent interactive and normalizes unknown values', () => {
    expect(DEFAULT_WINDOWS_UPDATE_INSTALL_MODE).toBe('interactive')
    expect(resolveWindowsUpdateInstallMode(undefined)).toBe('interactive')
    expect(resolveWindowsUpdateInstallMode({})).toBe('interactive')
    expect(resolveWindowsUpdateInstallMode({ windowsUpdateInstallMode: 'silent' })).toBe('silent')
    expect(resolveWindowsUpdateInstallMode({ windowsUpdateInstallMode: 'interactive' })).toBe(
      'interactive'
    )
    expect(normalizeWindowsUpdateInstallMode('invalid')).toBe('interactive')
  })

  it('runs interactively only for interactive restarts outside background launches', () => {
    expect(shouldRunSOrcaWindowsInstallerSilently({ restart: true, interactive: true }, {})).toBe(
      false
    )
    expect(
      shouldRunSOrcaWindowsInstallerSilently(
        { restart: true, interactive: true },
        { ORCA_BACKGROUND_LAUNCH: '1' }
      )
    ).toBe(true)
    expect(shouldRunSOrcaWindowsInstallerSilently({ restart: true, interactive: false }, {})).toBe(
      true
    )
    expect(shouldRunSOrcaWindowsInstallerSilently({ restart: false, interactive: true }, {})).toBe(
      true
    )
  })

  it('omits /S only when restarting interactively and always keeps /S on non-restart quits', () => {
    expect(buildSOrcaWindowsInstallerArgs({ restart: true, silent: false })).toEqual([
      '--updated',
      '--orca-deferred-update',
      '--force-run'
    ])
    expect(buildSOrcaWindowsInstallerArgs({ restart: true, silent: true })).toEqual([
      '--updated',
      '/S',
      '--orca-deferred-update',
      '--force-run'
    ])
    expect(buildSOrcaWindowsInstallerArgs({ restart: false, silent: false })).toEqual([
      '--updated',
      '/S',
      '--orca-deferred-update'
    ])
    expect(buildSOrcaWindowsInstallerArgs({ restart: false, silent: true })).toEqual([
      '--updated',
      '/S',
      '--orca-deferred-update'
    ])
  })
})
