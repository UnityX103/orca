import { useEffect, useRef, useState } from 'react'
import { useTransientToast } from '../../components/feedback/TransientToast'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { onPageAppInactive } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-app-inactive'
import { useFileSharer } from '../../platform/file-sharing/file-sharer'
import {
  FileShareRefusedError,
  type FileShareTarget
} from '../../platform/file-sharing/file-sharer-contract'
import { triggerError } from '../../platform/haptics/haptics'
import {
  runFileSaveWithGrantRetry,
  type RefreshFileSaveTarget
} from '../preview/file-save-grant-retry'

export function useMobileMediaSaveShare(
  shareTarget: FileShareTarget | null,
  title: string,
  refreshTarget?: RefreshFileSaveTarget
) {
  const t = useMobileTranslation()
  const sharer = useFileSharer()
  const pendingRef = useRef<object | null>(null)
  const sharerRef = useRef(sharer)
  const refreshRef = useRef(refreshTarget)
  const [sharing, setSharing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [shareError, setShareError] = useState('')
  const { message: toast, showToast } = useTransientToast()

  useEffect(() => {
    sharerRef.current = sharer
    refreshRef.current = refreshTarget
  })

  useEffect(() => {
    const cancel = () => {
      if (pendingRef.current) {
        pendingRef.current = null
        setSharing(false)
        setSaving(false)
        if (sharerRef.current?.cancelSave) {
          sharerRef.current.cancelSave()
        } else {
          sharerRef.current?.cancel()
        }
      }
    }
    const stopInactive = onPageAppInactive(cancel)
    return () => {
      stopInactive()
      cancel()
    }
  }, [])

  const saveMedia = () => {
    if (!sharer || !shareTarget || pendingRef.current) {
      return
    }
    const attempt = {}
    pendingRef.current = attempt
    setSaving(true)
    setShareError('')
    const run = runFileSaveWithGrantRetry(
      sharer,
      shareTarget,
      () => pendingRef.current === attempt,
      refreshRef.current
    )
    void run.then(
      (destination) => {
        if (pendingRef.current !== attempt) {
          return
        }
        pendingRef.current = null
        setSaving(false)
        if (destination === 'photos') {
          showToast(t('files.filePreviewSave.savedToPhotos', 'Saved to Photos'))
        } else if (destination === 'downloads') {
          showToast(t('files.filePreviewSave.savedToDownloads', 'Saved to Downloads'))
        }
      },
      (error: unknown) => {
        if (pendingRef.current !== attempt) {
          return
        }
        pendingRef.current = null
        setSaving(false)
        triggerError()
        showToast(
          error instanceof FileShareRefusedError
            ? error.message
            : t('files.filePreviewSave.failed', "Couldn't save {{name}}", { name: title })
        )
      }
    )
  }

  const shareMedia = () => {
    if (!sharer || !shareTarget || pendingRef.current) {
      return
    }
    const attempt = {}
    pendingRef.current = attempt
    setSharing(true)
    setShareError('')
    void sharer.share(shareTarget).then(
      () => {
        if (pendingRef.current === attempt) {
          pendingRef.current = null
          setSharing(false)
        }
      },
      (error: unknown) => {
        if (pendingRef.current !== attempt) {
          return
        }
        pendingRef.current = null
        setSharing(false)
        triggerError()
        setShareError(
          error instanceof FileShareRefusedError
            ? error.message
            : t('files.fileExplorerRowActions.shareFailed', "Couldn't share {{name}}", {
                name: title
              })
        )
      }
    )
  }

  return {
    available: sharer !== null && shareTarget !== null,
    sharing,
    saving,
    shareError,
    toast,
    saveMedia,
    shareMedia
  }
}
