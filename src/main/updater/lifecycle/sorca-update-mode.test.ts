import { expect, it, vi } from 'vitest'
import type { AutomaticUpdateMode } from '../../../shared/updater/automatic-update-mode'
import { listSOrcaReleaseBuilds, type SOrcaReleaseBuild } from '../releases/sorca-release-feed'
import { stageSOrcaPublishedUpdate } from '../local-package/sorca-local-update'
import { AUTO_UPDATE_CHECK_INTERVAL_MS, AUTO_UPDATE_RETRY_INTERVAL_MS } from './updater-state'
import { SOrcaUpdater } from './sorca-updater'

const mockQuit = vi.fn()
const mockGetVersion = vi.fn(() => '1.4.287+build.1.1')
vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getVersion: () => mockGetVersion(),
    getPath: () => '',
    quit: () => mockQuit()
  },
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('../releases/sorca-release-feed', () => ({ listSOrcaReleaseBuilds: vi.fn() }))
vi.mock('../local-package/sorca-windows-update-package', () => ({
  clearCompletedSOrcaWindowsUpdates: async () => {},
  sorcaWindowsInstallDirectory: async () => 'C:\\Users\\test\\AppData\\Local\\Programs\\orca'
}))
vi.mock('../local-package/sorca-local-update', () => ({
  stageSOrcaPublishedUpdate: vi.fn(),
  discardSOrcaPublishedUpdate: async () => {},
  hasStagedSOrcaPublishedUpdate: () => true,
  setSOrcaPublishedUpdateRestart: () => true
}))

const offer: SOrcaReleaseBuild = {
  tag: 'v1.4.287+build.2.1',
  version: '1.4.287+build.2.1',
  channel: 'stable',
  name: null,
  publishedAt: null,
  releaseUrl: 'https://example.test/release',
  installerUrl: null,
  windowsUpdate: { url: 'https://example.test/win', size: 1, sha256: '0'.repeat(64) },
  macUpdate: { url: 'https://example.test/mac', size: 1, sha256: '1'.repeat(64) }
}

it('ignores a retired background check after a manual check completes with updates off', async () => {
  const updater = new SOrcaUpdater()
  let mode: AutomaticUpdateMode = 'notify'
  const pending = Promise.withResolvers<SOrcaReleaseBuild[]>()
  const feed = vi.mocked(listSOrcaReleaseBuilds)
  feed.mockReturnValueOnce(pending.promise).mockResolvedValueOnce([offer])
  updater.setupAutoUpdater(null, { getAutomaticUpdateMode: () => mode })
  await vi.waitFor(() => expect(updater.getUpdateStatus().state).toBe('checking'))

  mode = 'off'
  updater.applyAutomaticUpdatesSetting()
  updater.checkForUpdates()
  expect(updater.getUpdateStatus().state).toBe('idle')
  updater.checkForUpdatesFromMenu()
  await vi.waitFor(() => expect(updater.getUpdateStatus().state).toBe('available'))
  pending.resolve([])
  await pending.promise
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: offer.version })
})

it('checks on schedule, stages only in Install, and revokes automatic quit installation in Off', async () => {
  class SupportedUpdater extends SOrcaUpdater {
    protected override get supportsStagedReleases(): boolean {
      return true
    }
  }
  vi.useFakeTimers()
  try {
    const updater = new SupportedUpdater()
    let mode: AutomaticUpdateMode = 'notify'
    const feed = vi.mocked(listSOrcaReleaseBuilds).mockReset().mockResolvedValue([offer])
    const stage = vi.mocked(stageSOrcaPublishedUpdate).mockResolvedValue({
      kind: 'staged',
      version: offer.version
    })
    updater.setupAutoUpdater(null, { getAutomaticUpdateMode: () => mode })
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_CHECK_INTERVAL_MS)
    expect(feed).toHaveBeenCalledTimes(2)
    expect(updater.getUpdateStatus().state).toBe('available')

    mode = 'auto'
    updater.applyAutomaticUpdatesSetting()
    await vi.advanceTimersByTimeAsync(0)
    expect(updater.getUpdateStatus()).toMatchObject({
      state: 'downloaded',
      automaticDownload: true,
      installOnQuit: true
    })
    const policy = stage.mock.calls[0]?.[2]
    expect(policy?.(false)).toBe(true)

    mode = 'off'
    updater.applyAutomaticUpdatesSetting()
    expect(policy?.(false)).toBe(false)
    expect(updater.getUpdateStatus().state).toBe('available')
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_CHECK_INTERVAL_MS)
    expect(feed).toHaveBeenCalledTimes(3)
  } finally {
    vi.useRealTimers()
  }
})

it('advertises remote server updates for packaged builds and retries transient download failures', async () => {
  class SupportedUpdater extends SOrcaUpdater {
    protected override get supportsStagedReleases(): boolean {
      return true
    }
  }
  vi.useFakeTimers()
  mockQuit.mockReset()
  mockGetVersion.mockReturnValue('1.4.287+build.1.1')
  try {
    const updater = new SupportedUpdater()
    const feed = vi.mocked(listSOrcaReleaseBuilds).mockReset().mockResolvedValue([offer])
    const stage = vi
      .mocked(stageSOrcaPublishedUpdate)
      .mockReset()
      .mockRejectedValueOnce(new Error('network reset'))
      .mockResolvedValueOnce({ kind: 'staged', version: offer.version })

    expect(updater.getRemoteServerUpdateSupport()).toEqual({
      installMode: 'interactive',
      automatic: false,
      reason: 'updater-unavailable'
    })

    updater.setupAutoUpdater(null, { getAutomaticUpdateMode: () => 'auto' })
    await vi.advanceTimersByTimeAsync(0)
    expect(updater.getRemoteServerUpdateSupport()).toEqual({
      installMode: 'interactive',
      automatic: true,
      reason: 'available'
    })
    expect(updater.getRemoteServerUpdaterSnapshot('rt-1')).not.toHaveProperty(
      'pinnedVersionSupported'
    )
    expect(updater.getUpdateStatus()).toMatchObject({
      state: 'error',
      failurePhase: 'download',
      retryable: true
    })

    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_RETRY_INTERVAL_MS)
    expect(feed).toHaveBeenCalledTimes(2)
    expect(stage).toHaveBeenCalledTimes(2)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'downloaded', version: offer.version })

    const installResult = updater.installRemoteServerUpdate('rt-1', {
      expectedVersion: offer.version
    })
    expect(installResult).toEqual({
      accepted: true,
      fromVersion: '1.4.287+build.1.1',
      targetVersion: offer.version,
      runtimeId: 'rt-1'
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(mockQuit).toHaveBeenCalledTimes(1)

    mockGetVersion.mockReturnValue('1.4.287+local.12345')
    expect(updater.getRemoteServerUpdateSupport()).toEqual({
      installMode: 'interactive',
      automatic: false,
      reason: 'manual-service-update-required'
    })
  } finally {
    mockGetVersion.mockReturnValue('1.4.287+build.1.1')
    vi.useRealTimers()
  }
})
