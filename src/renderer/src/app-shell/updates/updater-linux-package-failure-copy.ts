import { translate } from '@/i18n/i18n'
import { UPDATER_FAILURE_COPY } from '../../../../shared/updater/updater-failure-copy'

export const LINUX_PACKAGE_UPDATER_FAILURE_COPY = {
  linuxPackageMissing: () =>
    translate('updates.failure.linuxPackageMissing', UPDATER_FAILURE_COPY.linuxPackageMissing),
  linuxPackageNotRegular: () =>
    translate(
      'updates.failure.linuxPackageNotRegular',
      UPDATER_FAILURE_COPY.linuxPackageNotRegular
    ),
  linuxPackageHashMismatch: () =>
    translate(
      'updates.failure.linuxPackageHashMismatch',
      UPDATER_FAILURE_COPY.linuxPackageHashMismatch
    ),
  linuxPackageReadFailed: () =>
    translate(
      'updates.failure.linuxPackageReadFailed',
      UPDATER_FAILURE_COPY.linuxPackageReadFailed
    ),
  linuxPackageNoSudo: () =>
    translate('updates.failure.linuxPackageNoSudo', UPDATER_FAILURE_COPY.linuxPackageNoSudo),
  linuxPackageNoPackageManager: () =>
    translate(
      'updates.failure.linuxPackageNoPackageManager',
      UPDATER_FAILURE_COPY.linuxPackageNoPackageManager
    ),
  linuxPackageInvalidPath: () =>
    translate(
      'updates.failure.linuxPackageInvalidPath',
      UPDATER_FAILURE_COPY.linuxPackageInvalidPath
    ),
  linuxPackageMarkerUnusable: () =>
    translate(
      'updates.failure.linuxPackageMarkerUnusable',
      UPDATER_FAILURE_COPY.linuxPackageMarkerUnusable
    ),
  linuxPackageExternallyManaged: () =>
    translate(
      'updates.failure.linuxPackageExternallyManaged',
      UPDATER_FAILURE_COPY.linuxPackageExternallyManaged
    ),
  linuxPackageManualInstall: () =>
    translate(
      'updates.failure.linuxPackageManualInstall',
      UPDATER_FAILURE_COPY.linuxPackageManualInstall
    ),
  linuxPackageMetadataUnusable: () =>
    translate(
      'updates.failure.linuxPackageMetadataUnusable',
      UPDATER_FAILURE_COPY.linuxPackageMetadataUnusable
    )
}
