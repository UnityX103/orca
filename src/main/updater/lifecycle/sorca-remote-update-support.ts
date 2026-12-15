import { app } from 'electron'
import type {
  RemoteServerUpdaterSnapshot,
  RemoteServerUpdateSupport
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import { SORCA_DEVELOPMENT_VERSION } from '../../../shared/app-lifecycle/identity/sorca-build-version'
import type { UpdateInstallMode } from './updater-state'

export function resolveSOrcaRemoteServerUpdateSupport(options: {
  forkInitialized: boolean
  supportsStagedReleases: boolean
  installMode: UpdateInstallMode
}): RemoteServerUpdateSupport {
  if (!options.forkInitialized) {
    return {
      installMode: options.installMode,
      automatic: false,
      reason: 'updater-unavailable'
    }
  }
  if (!options.supportsStagedReleases || SORCA_DEVELOPMENT_VERSION.test(app.getVersion())) {
    return {
      installMode: options.installMode,
      automatic: false,
      reason: 'manual-service-update-required'
    }
  }
  return {
    installMode: options.installMode,
    automatic: true,
    reason: 'available'
  }
}

export function buildSOrcaRemoteServerUpdaterSnapshot(options: {
  runtimeId: string
  support: RemoteServerUpdateSupport
  status: UpdateStatus
}): RemoteServerUpdaterSnapshot {
  return {
    appVersion: app.getVersion(),
    runtimeId: options.runtimeId,
    support: options.support,
    status: options.status
  }
}
