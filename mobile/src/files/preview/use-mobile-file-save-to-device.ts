import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useFocusEffect, useNavigation } from 'expo-router'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { onPageAppInactive } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-app-inactive'
import { useFileSharer } from '../../platform/file-sharing/file-sharer'
import {
  FileShareRefusedError,
  type FileShareTarget
} from '../../platform/file-sharing/file-sharer-contract'
import { triggerError } from '../../platform/haptics/haptics'
import {
  refreshTerminalArtifactSourceAfterGrantFailure,
  type MobileTerminalArtifactPreviewSource
} from '../terminal-artifacts/mobile-terminal-artifact-grant-refresh'
import type { MobileStateAction } from '../../components/feedback/MobileStateView'
import { runFileSaveWithGrantRetry, type RefreshFileSaveTarget } from './file-save-grant-retry'
import type { MobileFilePreviewRpcSender } from './mobile-file-preview-operations'
import type { MobileFilePreviewSource } from './mobile-file-preview-request'
import type { MobileFilePreviewResult } from './mobile-file-preview-response'
import type { MobileFilePreviewShare } from './use-mobile-file-preview-share'

export type { RefreshFileSaveTarget }

export function previewSourceSaveTarget(
  source: MobileFilePreviewSource | null,
  displayPath: string
): FileShareTarget | null {
  if (!source) {
    return null
  }
  if (source.source === 'terminalArtifact') {
    return {
      worktreeId: source.worktreeId,
      absolutePath: source.absolutePath,
      grantId: source.grantId
    }
  }
  return displayPath ? { worktreeId: source.worktreeId, relativePath: displayPath } : null
}

export function chatAttachmentSaveTarget(
  path: string,
  worktreeId: string | undefined
): FileShareTarget | null {
  return path ? { attachmentPath: path, ...(worktreeId ? { worktreeId } : {}) } : null
}

export function withRefreshedTerminalArtifactMedia(
  preview: MobileFilePreviewResult,
  source: MobileTerminalArtifactPreviewSource
): MobileFilePreviewResult {
  return preview.status === 'ready' &&
    preview.kind === 'media' &&
    preview.media.source === 'terminalArtifact'
    ? { ...preview, media: { ...preview.media, artifact: source } }
    : preview
}

export function unavailableFilePreviewAction(
  saveToDevice: MobileFilePreviewShare | null,
  share: MobileFilePreviewShare | null,
  t: ReturnType<typeof useMobileTranslation>
): MobileStateAction | null {
  if (saveToDevice) {
    return !saveToDevice.busy && !saveToDevice.failure
      ? {
          label: t('files.filePreviewSave.saveToDevice', 'Save to device'),
          onPress: saveToDevice.onPress
        }
      : null
  }
  return share && !share.busy && !share.failure
    ? { label: t('files.fileExplorerRowActions.share', 'Share'), onPress: share.onPress }
    : null
}

export async function refreshTerminalArtifactSaveTarget(
  client: MobileFilePreviewRpcSender | null,
  connected: boolean,
  source: MobileFilePreviewSource | null,
  onRefreshed: (source: MobileTerminalArtifactPreviewSource) => void
): Promise<FileShareTarget | null> {
  if (!client || !connected || source?.source !== 'terminalArtifact') {
    return null
  }
  const refreshed = await refreshTerminalArtifactSourceAfterGrantFailure(
    client,
    source,
    { code: 'terminal_file_grant_expired', message: 'terminal_file_grant_expired' },
    { refreshGrant: true }
  )
  if (!refreshed) {
    return null
  }
  onRefreshed(refreshed)
  return previewSourceSaveTarget(refreshed, refreshed.absolutePath)
}

export function usePreviewSourceSaveToDevice(options: {
  scope: string | null
  source: MobileFilePreviewSource | null
  sourceRef: { current: MobileFilePreviewSource | null }
  displayPath: string
  title: string
  client: MobileFilePreviewRpcSender | null
  connected: boolean
  onRefreshed: (source: MobileTerminalArtifactPreviewSource) => void
  onSavedToast: (message: string) => void
}) {
  const {
    scope,
    source,
    sourceRef,
    displayPath,
    title,
    client,
    connected,
    onRefreshed,
    onSavedToast
  } = options
  const isArtifact = source?.source === 'terminalArtifact'
  const target = useMemo(() => previewSourceSaveTarget(source, displayPath), [displayPath, source])
  const refreshTarget = useCallback(
    () => refreshTerminalArtifactSaveTarget(client, connected, sourceRef.current, onRefreshed),
    [client, connected, onRefreshed, sourceRef]
  )
  const saveToDevice = useMobileFileSaveToDevice(
    scope,
    target,
    title,
    onSavedToast,
    isArtifact ? refreshTarget : undefined
  )
  return { saveToDevice, refreshShareTarget: isArtifact ? refreshTarget : undefined }
}

export function useMobileFileSaveToDevice(
  scope: string | null,
  target: FileShareTarget | null,
  name: string,
  onSavedToast?: (message: string) => void,
  refreshTarget?: RefreshFileSaveTarget
): MobileFilePreviewShare | null {
  const t = useMobileTranslation()
  const sharer = useFileSharer()
  const navigation = useNavigation()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ message: string; retryable: boolean } | null>(null)
  const pendingRef = useRef<object | null>(null)
  const sharerRef = useRef(sharer)
  const toastRef = useRef(onSavedToast)
  const refreshRef = useRef(refreshTarget)
  useEffect(() => {
    sharerRef.current = sharer
    toastRef.current = onSavedToast
    refreshRef.current = refreshTarget
  })

  const cancel = useCallback(() => {
    if (pendingRef.current) {
      pendingRef.current = null
      setBusy(false)
      const current = sharerRef.current
      if (current?.cancelSave) {
        current.cancelSave()
      } else {
        current?.cancel()
      }
    }
  }, [])

  useFocusEffect(useCallback(() => cancel, [cancel]))
  useEffect(() => onPageAppInactive(cancel), [cancel])
  useLayoutEffect(
    () => () => {
      cancel()
      setFailure(null)
    },
    [cancel, scope]
  )

  if (!sharer || !target) {
    return null
  }

  const onPress = () => {
    if (pendingRef.current || !navigation.isFocused()) {
      return
    }
    const attempt = {}
    pendingRef.current = attempt
    setFailure(null)
    setBusy(true)
    const run = runFileSaveWithGrantRetry(
      sharer,
      target,
      () => pendingRef.current === attempt,
      refreshRef.current
    )
    void run.then(
      (destination) => {
        if (pendingRef.current !== attempt) {
          return
        }
        pendingRef.current = null
        setBusy(false)
        if (destination === 'photos') {
          toastRef.current?.(t('files.filePreviewSave.savedToPhotos', 'Saved to Photos'))
        } else if (destination === 'downloads') {
          toastRef.current?.(t('files.filePreviewSave.savedToDownloads', 'Saved to Downloads'))
        }
      },
      (error: unknown) => {
        if (pendingRef.current !== attempt) {
          return
        }
        pendingRef.current = null
        setBusy(false)
        triggerError()
        const refused = error instanceof FileShareRefusedError
        setFailure({
          message: refused
            ? error.message
            : t('files.filePreviewSave.failed', "Couldn't save {{name}}", { name }),
          retryable: !refused
        })
      }
    )
  }

  return {
    busy,
    failure,
    cancel,
    onPress,
    savingVideo: false,
    saveVideo: null,
    retrySaveVideo: null
  }
}
