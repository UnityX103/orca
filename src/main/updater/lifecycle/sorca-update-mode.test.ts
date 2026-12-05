import { expect, it, vi } from 'vitest'
import type { AutomaticUpdateMode } from '../../../shared/updater/automatic-update-mode'
import { listSOrcaReleaseBuilds, type SOrcaReleaseBuild } from '../releases/sorca-release-feed'
import { stageSOrcaPublishedUpdate } from '../local-package/sorca-local-update'
import { AUTO_UPDATE_CHECK_INTERVAL_MS } from './updater-state'
import { SOrcaUpdater } from './sorca-updater'

vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '1.4.287+build.1.1', getPath: () => '' }
}))
vi.mock('../releases/sorca-release-feed', () => ({ listSOrcaReleaseBuilds: vi.fn() }))
vi.mock('../local-package/sorca-windows-update-package', () => ({
  clearCompletedSOrcaWindowsUpdates: async () => {}
}))
vi.mock('../local-package/sorca-local-update', () => ({
  stageSOrcaPublishedUpdate: vi.fn(),
  discardSOrcaPublishedUpdate: async () => {}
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
