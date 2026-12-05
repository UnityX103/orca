import { expect, it } from 'vitest'
import { buildUpdateCardErrorModel } from './update-card-error-model'

it.each([null, '1.4.290+build.2.1'])(
  'preserves the retry policy for an install error with cached version %s',
  (cachedVersion) => {
    const noop = () => {}
    const onRecheck = () => {}
    const installError = (retryable: boolean) =>
      buildUpdateCardErrorModel(
        {
          status: { state: 'error', failurePhase: 'install', retryable, message: 'Update failed' },
          isLocalBuild: false,
          cachedVersion,
          installError: null,
          compatibilityRelaunching: false,
          compatibilitySetupError: null,
          onChooseLocalBuild: noop,
          onEnableHttp1Compatibility: noop,
          onRetryDownload: noop,
          onRecheck,
          onInstallRetry: noop,
          onQuitToInstall: noop
        },
        (_key, fallback) => fallback
      )

    expect(installError(false)?.primaryAction).toBeUndefined()
    expect(installError(true)?.primaryAction?.onClick).toBe(onRecheck)
  }
)
