import { app, shell, type BrowserWindow } from 'electron'
import type { ReleaseBuild, ReleaseChannel } from '../../../shared/updater/release-channel'
import type {
  QuitAndInstallAdmission,
  UpdateCheckOptions
} from '../../../shared/updater/update-status-types'
import {
  isSOrcaVersion,
  SORCA_DEVELOPMENT_VERSION
} from '../../../shared/app-lifecycle/identity/sorca-build-version'
import type { ReleaseBuildListOptions } from '../releases/updater-release-build-cache'
import { compareSOrcaBuilds } from '../releases/sorca-build-order'
import { listSOrcaReleaseBuilds, type SOrcaReleaseBuild } from '../releases/sorca-release-feed'
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  AUTO_UPDATE_RETRY_INTERVAL_MS,
  type UpdateInstallTrigger
} from './updater-state'
import { updateDelayDaysToMs } from '../../../shared/updater/update-delay'
import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import { managesUpdates } from '../releases/updater-release-policy'
import { getDelayedUpdateWakeDelayMs, toDelayedUpdate } from '../releases/updater-release-delay'
import { UpdaterCodedError, updaterErrorMessage } from './updater-coded-error'
import type { UpdaterSetupOptions } from './updater-setup'
import { SOrcaReleaseUpdater } from './sorca-release-updater'
import { clearCompletedSOrcaWindowsUpdates } from '../local-package/sorca-windows-update-package'

export class SOrcaUpdater extends SOrcaReleaseUpdater {
  private forkCheck?: { userInitiated: boolean }
  private offeredInstaller: SOrcaReleaseBuild | undefined

  protected override get usesFork(): boolean {
    return app.isPackaged && isSOrcaVersion(app.getVersion())
  }

  override setupAutoUpdater(mainWindow: BrowserWindow | null, opts?: UpdaterSetupOptions): void {
    if (!this.usesFork) {
      return super.setupAutoUpdater(mainWindow, opts)
    }
    this.getMainWindow = opts?.getMainWindow ?? (() => mainWindow)
    this.getAutomaticUpdateMode = opts?.getAutomaticUpdateMode ?? null
    this.getAutomaticUpdates = opts?.getAutomaticUpdates ?? null
    this.getWindowsUpdateInstallMode = opts?.getWindowsUpdateInstallMode ?? null
    this.persistLastUpdateCheckAt = opts?.setLastUpdateCheckAt ?? null
    this.getUpdateDelayDays = opts?.getUpdateDelayDays ?? null
    this.getTeamUpdatePolicy = opts?.getTeamUpdatePolicy ?? null
    this.onBeforeQuitCleanup = opts?.onBeforeQuit ?? null
    this.onBeforeQuitFailure = opts?.onBeforeQuitFailure ?? 'continue'
    this.updateInstallMode = opts?.installMode ?? 'interactive'
    if (!this.forkInitialized) {
      this.forkInitialized = true
      let managed = managesUpdates(this.getTeamUpdatePolicy?.())
      opts?.onTeamUpdatePolicyChanged?.(() => {
        const next = managesUpdates(this.getTeamUpdatePolicy?.())
        if (next !== managed) {
          managed = next
          if (!this.holdForkUpdateForTeam()) {
            this.runBackgroundUpdateCheck()
          }
        }
      })
      if (process.platform === 'win32' && this.updateInstallMode === 'interactive') {
        void this.resumeWindowsUpdateChecks()
      } else {
        this.runBackgroundUpdateCheck()
      }
    }
  }

  private async resumeWindowsUpdateChecks(): Promise<void> {
    const receipt = await clearCompletedSOrcaWindowsUpdates(
      app.getPath('userData'),
      app.getVersion()
    ).catch((error: unknown) => console.warn(error))
    if (this.currentStatus.state !== 'idle') {
      return
    }
    if (receipt && receipt.outcome !== 'installed') {
      if (!this.holdForkUpdateForTeam()) {
        this.sendStatus({
          state: 'error',
          version: receipt.version,
          failurePhase: 'install',
          ...updaterCodedMessage(
            receipt.outcome === 'another-instance-running'
              ? 'sorcaWindowsRunningInstances'
              : 'sorcaWindowsInstallDeferred'
          )
        })
        this.scheduleForkCheck(AUTO_UPDATE_RETRY_INTERVAL_MS)
      }
      return
    }
    this.runBackgroundUpdateCheck()
  }

  override checkForUpdates(): void {
    if (!this.usesFork) {
      return super.checkForUpdates()
    }
    this.runBackgroundUpdateCheck()
  }

  override checkForUpdatesFromMenu(options?: UpdateCheckOptions): void {
    if (!this.usesFork) {
      return super.checkForUpdatesFromMenu(options)
    }
    this.checkFork(true, options)
  }

  protected override runBackgroundUpdateCheck(): boolean {
    return this.usesFork ? this.checkFork(false) : super.runBackgroundUpdateCheck()
  }

  override listAvailableReleaseBuilds(
    channel: ReleaseChannel,
    options?: ReleaseBuildListOptions
  ): Promise<ReleaseBuild[]> {
    if (!this.usesFork) {
      return super.listAvailableReleaseBuilds(channel, options)
    }
    return channel === 'stable' ? listSOrcaReleaseBuilds() : Promise.resolve([])
  }

  override downloadUpdate(automatic = false): void {
    if (!this.usesFork) {
      return super.downloadUpdate(automatic)
    }
    if (this.holdForkUpdateForTeam(!automatic) || this.stagedRelease) {
      return
    }
    const offer = this.offeredInstaller
    const state = this.currentStatus
    if (
      !offer ||
      (state.state !== 'available' &&
        !(state.state === 'error' && state.failurePhase === 'download' && state.retryable))
    ) {
      return
    }
    if (
      this.hasStagedReleaseAsset(offer) &&
      compareSOrcaBuilds(offer.version, app.getVersion()) > 0
    ) {
      void this.downloadStagedRelease(offer, automatic)
    } else if (!automatic && offer.installerUrl && this.updateInstallMode === 'interactive') {
      void shell.openExternal(offer.installerUrl).catch((error: unknown) => {
        this.sendStatus({ state: 'error', message: String(error), failurePhase: 'download' })
      })
    }
  }

  override applyAutomaticUpdatesSetting(): void {
    if (!this.usesFork) {
      return super.applyAutomaticUpdatesSetting()
    }
    if (!this.forkInitialized) {
      return
    }
    if (
      !this.isAutomaticDownloadAndInstallEnabled() &&
      this.stagedRelease?.automatic &&
      !this.quitAndInstallInProgress
    ) {
      this.cancelStagedRelease()
      this.sendForkOffer(this.offeredInstaller)
    }
    if (!this.areBackgroundUpdateChecksEnabled()) {
      this.clearAutomaticUpdateTimers()
      if (this.forkCheck && !this.forkCheck.userInitiated) {
        this.forkCheck = undefined
        this.sendStatus({ state: 'idle' })
      }
      return
    }
    if (!this.runBackgroundUpdateCheck()) {
      this.scheduleForkCheck(AUTO_UPDATE_CHECK_INTERVAL_MS)
    }
  }

  override quitAndInstall(
    trigger: UpdateInstallTrigger = 'manual',
    isCurrentTeamRestart?: () => boolean
  ): QuitAndInstallAdmission {
    if (!this.usesFork) {
      return super.quitAndInstall(trigger, isCurrentTeamRestart)
    }
    if (trigger !== 'manual' && trigger !== 'remote') {
      return { accepted: false, reason: 'unsupported-install' }
    }
    if (this.quitAndInstallInProgress) {
      return { accepted: true, deferred: true }
    }
    return this.restartStagedRelease(trigger)
  }

  protected holdForkUpdateForTeam(userInitiated = false): boolean {
    if (!managesUpdates(this.getTeamUpdatePolicy?.())) {
      return false
    }
    this.offeredInstaller = undefined
    this.delayedUpdate = null
    this.cancelStagedRelease()
    this.sendStatus({
      state: 'error',
      retryable: false,
      ...updaterCodedMessage('teamUpdatePolicy'),
      userInitiated
    })
    return true
  }

  protected sendForkOffer(offer: SOrcaReleaseBuild | undefined, userInitiated = false): void {
    this.sendStatus(
      offer
        ? {
            state: 'available',
            version: offer.version,
            releaseUrl: offer.releaseUrl,
            changelog: null
          }
        : { state: 'not-available', userInitiated }
    )
  }

  private checkFork(userInitiated: boolean, options?: UpdateCheckOptions): boolean {
    const tag = options?.targetTag
    if (
      (!userInitiated &&
        (!this.areBackgroundUpdateChecksEnabled() ||
          SORCA_DEVELOPMENT_VERSION.test(app.getVersion()))) ||
      (this.forkCheck && (!userInitiated || this.forkCheck.userInitiated)) ||
      this.stagedRelease ||
      this.quitAndInstallInProgress
    ) {
      return false
    }
    if (this.holdForkUpdateForTeam(userInitiated)) {
      return false
    }
    const check = { userInitiated }
    this.forkCheck = check
    this.offeredInstaller = undefined
    this.delayedUpdate = null
    this.sendStatus({ state: 'checking', userInitiated })
    let delay = AUTO_UPDATE_CHECK_INTERVAL_MS
    void listSOrcaReleaseBuilds()
      .then((builds) => {
        if (this.forkCheck !== check || this.holdForkUpdateForTeam(userInitiated)) {
          return
        }
        const candidate = tag
          ? builds.find((build) => build.tag === tag)
          : builds.find((build) => compareSOrcaBuilds(build.version, app.getVersion()) > 0)
        const available = this.respectUpdateDelay(candidate, options)
        this.recordCompletedUpdateCheck()
        this.offeredInstaller = available
        this.sendForkOffer(available, userInitiated)
        if (
          !userInitiated &&
          available &&
          this.hasStagedReleaseAsset(available) &&
          this.isAutomaticDownloadAndInstallEnabled()
        ) {
          this.downloadUpdate(true)
        }
      })
      .catch((error: unknown) => {
        delay = AUTO_UPDATE_RETRY_INTERVAL_MS
        if (this.forkCheck === check && !this.holdForkUpdateForTeam(userInitiated)) {
          this.sendStatus({ state: 'error', ...updaterErrorMessage(error), userInitiated })
        }
      })
      .finally(() => {
        if (this.forkCheck !== check) {
          return
        }
        this.forkCheck = undefined
        // Fast download failures already decided their retry delay; do not overwrite it with the long check interval.
        if (
          this.currentStatus.state === 'error' &&
          this.currentStatus.failurePhase === 'download'
        ) {
          return
        }
        const delayed = this.delayedUpdate
        const wake = delayed && getDelayedUpdateWakeDelayMs(delayed, Date.now())
        this.scheduleForkCheck(wake === null ? delay : Math.min(delay, wake))
      })
    return true
  }

  private respectUpdateDelay(
    candidate: SOrcaReleaseBuild | undefined,
    options: UpdateCheckOptions | undefined
  ): SOrcaReleaseBuild | undefined {
    const delayDays = this.getUpdateDelayDays?.() ?? 0
    if (!candidate || options?.targetTag || options?.ignoreUpdateDelay || delayDays <= 0) {
      return candidate
    }
    const releasedAt = Date.parse(candidate.publishedAt ?? '')
    if (!Number.isFinite(releasedAt)) {
      throw new UpdaterCodedError('sorcaReleaseDateUnavailable')
    }
    if (releasedAt <= Date.now() - updateDelayDaysToMs(delayDays)) {
      return candidate
    }
    this.delayedUpdate = toDelayedUpdate({ ...candidate, releasedAt }, delayDays)
    return undefined
  }
}
