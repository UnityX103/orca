import { app } from 'electron'
import type { SOrcaReleaseBuild } from '../releases/sorca-release-feed'
import type {
  RemoteServerUpdaterSnapshot,
  RemoteServerUpdateSupport
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import type {
  QuitAndInstallAdmission,
  UpdateStatus
} from '../../../shared/updater/update-status-types'
import { SORCA_DEVELOPMENT_VERSION } from '../../../shared/app-lifecycle/identity/sorca-build-version'
import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import { managesUpdates } from '../releases/updater-release-policy'
import { AUTO_UPDATE_RETRY_INTERVAL_MS, type UpdateInstallTrigger } from './updater-state'
import { updaterErrorMessage } from './updater-coded-error'
import { releaseSessionsForInstaller } from './updater-installer-session-release'
import {
  buildSOrcaRemoteServerUpdaterSnapshot,
  resolveSOrcaRemoteServerUpdateSupport
} from './sorca-remote-update-support'
import { UpdaterSetup } from './updater-setup'
import {
  discardSOrcaPublishedUpdate,
  getSOrcaLocalUpdateStatus,
  hasStagedSOrcaPublishedUpdate,
  setSOrcaPublishedUpdateRestart,
  stageSOrcaPublishedUpdate,
  type PublishedUpdateInstallPolicy
} from '../local-package/sorca-local-update'
import { describeMacUpdateBlockers } from '../mac-install/mac-browser-sidecar-recovery'
import { getMacUpdateRunningInstances } from '../mac-install/macos-update-running-instances'
import { sorcaWindowsInstallDirectory } from '../local-package/sorca-windows-update-package'

type SOrcaReleaseUpdate = {
  offer: SOrcaReleaseBuild
  automatic: boolean
  canInstall: PublishedUpdateInstallPolicy
}

export abstract class SOrcaReleaseUpdater extends UpdaterSetup {
  protected quitAndInstallInProgress = false
  private autoUpdateCheckTimer?: NodeJS.Timeout

  protected clearAutomaticUpdateTimers(): void {
    clearTimeout(this.autoUpdateCheckTimer)
    this.autoUpdateCheckTimer = undefined
  }

  protected abstract runBackgroundUpdateCheck(): boolean
  protected forkInitialized = false
  protected stagedRelease: SOrcaReleaseUpdate | undefined

  protected abstract get usesFork(): boolean
  protected abstract holdForkUpdateForTeam(userInitiated?: boolean): boolean
  protected abstract sendForkOffer(
    offer: SOrcaReleaseBuild | undefined,
    userInitiated?: boolean
  ): void

  protected scheduleForkCheck(delay: number): void {
    if (this.supportsStagedReleases && !SORCA_DEVELOPMENT_VERSION.test(app.getVersion())) {
      this.clearAutomaticUpdateTimers()
      this.autoUpdateCheckTimer = setTimeout(() => this.runBackgroundUpdateCheck(), delay)
      this.autoUpdateCheckTimer?.unref()
    }
  }

  cancelSOrcaUpdateRestart(): void {
    if (this.usesFork) {
      this.cancelStagedReleaseRestart()
    }
  }

  protected get supportsStagedReleases(): boolean {
    return (
      this.updater.settings.installMode === 'interactive' &&
      ((process.platform === 'darwin' && process.arch === 'arm64') ||
        (process.platform === 'win32' && process.arch === 'x64'))
    )
  }

  protected hasStagedReleaseAsset(offer: SOrcaReleaseBuild): boolean {
    return (
      this.supportsStagedReleases &&
      Boolean(process.platform === 'win32' ? offer.windowsUpdate : offer.macUpdate)
    )
  }

  override getRemoteServerUpdateSupport(): RemoteServerUpdateSupport {
    return this.usesFork
      ? resolveSOrcaRemoteServerUpdateSupport({
          forkInitialized: this.forkInitialized,
          supportsStagedReleases: this.supportsStagedReleases,
          installMode: this.updater.settings.installMode
        })
      : super.getRemoteServerUpdateSupport()
  }

  override getRemoteServerUpdaterSnapshot(runtimeId: string): RemoteServerUpdaterSnapshot {
    return this.usesFork
      ? buildSOrcaRemoteServerUpdaterSnapshot({
          runtimeId,
          support: this.getRemoteServerUpdateSupport(),
          status: this.getUpdateStatus()
        })
      : super.getRemoteServerUpdaterSnapshot(runtimeId)
  }

  protected restartStagedRelease(
    trigger: UpdateInstallTrigger = 'manual'
  ): QuitAndInstallAdmission {
    const update = this.stagedRelease
    if (this.holdForkUpdateForTeam(true)) {
      this.updater.status.notifyWindow('updater:quitAndInstallAborted')
      return { accepted: false, reason: 'team-policy' }
    }
    if (!update || !hasStagedSOrcaPublishedUpdate(update.canInstall)) {
      this.updater.status.notifyWindow('updater:quitAndInstallAborted')
      return { accepted: false, reason: 'unsupported-install' }
    }
    this.quitAndInstallInProgress = true
    void this.restartIntoStagedRelease(update, trigger)
    return { accepted: true }
  }

  protected cancelStagedReleaseRestart(): void {
    if (!this.updater.handoff.isQuittingForUpdate) {
      return
    }
    this.updater.handoff.reset()
    this.quitAndInstallInProgress = false
    const update = this.stagedRelease
    if (update && setSOrcaPublishedUpdateRestart(update.canInstall, false)) {
      if (update.canInstall(false)) {
        this.sendStagedReleaseReady(update)
      } else {
        this.applyAutomaticUpdatesSetting()
      }
    }
    this.updater.status.notifyWindow('updater:quitAndInstallAborted')
  }

  private async restartIntoStagedRelease(
    update: SOrcaReleaseUpdate,
    trigger: UpdateInstallTrigger = 'manual'
  ): Promise<void> {
    const { offer, canInstall } = update
    this.sendStagedReleaseReady(update, true)
    try {
      const executable = app.getPath('exe')
      const blockers =
        process.platform === 'darwin' ? await getMacUpdateRunningInstances(executable) : []
      if (blockers.length > 0) {
        const instances = await describeMacUpdateBlockers(executable, blockers)
        if (this.stagedRelease === update) {
          this.updater.requiredRestart.sendInstallFailure({
            state: 'error',
            version: offer.version,
            retryAction: 'install',
            installBlock: { reason: 'running-instances', instances },
            ...updaterCodedMessage('sorcaMacRunningInstances')
          })
        }
        return
      }
      if (process.platform === 'win32') {
        await sorcaWindowsInstallDirectory(executable)
      }
      await this.updater.preparation.runBeforeQuitCleanup()
      if (
        trigger !== 'manual' &&
        !(await this.updater.preparation.prepareRenderer(offer.version))
      ) {
        return
      }
      if (
        this.stagedRelease !== update ||
        this.holdForkUpdateForTeam(true) ||
        !setSOrcaPublishedUpdateRestart(canInstall, true, {
          interactive:
            trigger === 'manual' && this.updater.settings.windowsUpdateInstallMode !== 'silent'
        })
      ) {
        this.updater.handoff.reset()
        return
      }
      this.updater.handoff.begin()
      if (trigger !== 'manual') {
        releaseSessionsForInstaller()
      }
      app.quit()
    } catch (error) {
      this.updater.handoff.reset()
      setSOrcaPublishedUpdateRestart(canInstall, false)
      if (this.stagedRelease === update) {
        console.warn('[sorca-update] Restart preflight failed', error)
        this.updater.requiredRestart.sendInstallFailure({
          state: 'error',
          version: offer.version,
          retryAction: 'install',
          ...updaterCodedMessage('sorcaMacRestartFailed')
        })
      }
    } finally {
      if (this.quitAndInstallInProgress && !this.updater.handoff.isQuittingForUpdate) {
        this.quitAndInstallInProgress = false
        this.updater.status.notifyWindow('updater:quitAndInstallAborted')
        if (
          this.stagedRelease?.automatic &&
          !this.updater.settings.isAutomaticDownloadAndInstallEnabled()
        ) {
          this.applyAutomaticUpdatesSetting()
        }
      }
    }
  }

  protected cancelStagedRelease(): void {
    const update = this.stagedRelease
    if (update) {
      this.stagedRelease = undefined
      void discardSOrcaPublishedUpdate(update.canInstall).catch(console.warn)
    }
  }

  private sendStagedReleaseReady(
    { offer, automatic }: SOrcaReleaseUpdate,
    installing = false
  ): void {
    this.updater.status.send({
      state: 'downloaded',
      version: offer.version,
      releaseUrl: offer.releaseUrl,
      automaticDownload: automatic,
      installOnQuit: true,
      ...(installing ? { installing: true } : {})
    })
  }

  protected async downloadStagedRelease(
    offer: SOrcaReleaseBuild,
    automatic: boolean
  ): Promise<void> {
    const canInstall = (restartRequested: boolean): boolean =>
      !managesUpdates(this.updater.settings.teamPolicy()) &&
      (restartRequested ||
        !automatic ||
        this.updater.settings.isAutomaticDownloadAndInstallEnabled())
    const update = { offer, automatic, canInstall }
    const downloadStatus: Extract<UpdateStatus, { state: 'downloading' }> = {
      state: 'downloading',
      percent: 0,
      version: offer.version,
      automaticDownload: automatic
    }
    try {
      const preparation = stageSOrcaPublishedUpdate(
        offer,
        (percent) => {
          if (this.stagedRelease === update) {
            this.updater.status.send({ ...downloadStatus, percent })
          }
        },
        canInstall
      )
      if (!preparation) {
        if (!automatic && getSOrcaLocalUpdateStatus()?.pendingVersion) {
          this.updater.status.send({
            state: 'error',
            version: offer.version,
            failurePhase: 'download',
            retryable: true,
            ...updaterCodedMessage('sorcaLocalUpdatePending')
          })
        }
        return
      }
      this.stagedRelease = update
      this.updater.status.send(downloadStatus)
      const result = await preparation
      if (this.stagedRelease !== update) {
        return
      }
      if (result.kind === 'staged' && canInstall(false)) {
        this.sendStagedReleaseReady(update)
        return
      }
      this.cancelStagedRelease()
      if (this.holdForkUpdateForTeam()) {
        return
      }
      if (result.kind === 'error') {
        const reason =
          result.reason === 'signing-identity'
            ? 'sorcaMacSigningIdentity'
            : result.reason === 'system-version'
              ? 'sorcaMacSystemVersion'
              : 'sorcaMacStagingFailed'
        this.updater.status.send({
          state: 'error',
          version: offer.version,
          failurePhase: 'download',
          retryable: result.reason === 'prepare-failed',
          ...updaterCodedMessage(reason)
        })
        if (automatic && result.reason === 'prepare-failed') {
          this.scheduleForkCheck(AUTO_UPDATE_RETRY_INTERVAL_MS)
        }
      } else {
        this.sendForkOffer(offer)
      }
    } catch (error) {
      if (this.stagedRelease === update) {
        this.cancelStagedRelease()
        this.updater.status.send({
          state: 'error',
          version: offer.version,
          failurePhase: 'download',
          retryable: true,
          ...updaterErrorMessage(error)
        })
        if (automatic) {
          this.scheduleForkCheck(AUTO_UPDATE_RETRY_INTERVAL_MS)
        }
      }
    }
  }
}
