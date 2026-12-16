import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { WorktreeRecycleHostStatus } from '../../../../../shared/worktree/recycle/worktree-recycle-types'
import { Button } from '../../ui/button'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { repositoryRecycleHostGateLabel } from '../repository/worktrees/repository-recycle-settings'

export function WorkspaceRecycleHostControl({
  status,
  onStatus
}: {
  status: WorktreeRecycleHostStatus | null | undefined
  onStatus: (status: WorktreeRecycleHostStatus | null) => void
}) {
  const t = useTranslate()
  const web = isWebClientLocation()
  const preference = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeWorktreeRecycleEnabled
  )
  const [enabled, setEnabled] = useState<boolean>()
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (web) {
      return
    }
    let current = true
    void window.api.worktrees.recycleHostStatus().then(
      (result) => {
        if (current) {
          onStatus(result)
        }
      },
      () => {
        if (current) {
          onStatus(null)
        }
      }
    )
    return () => {
      current = false
    }
  }, [onStatus, preference, web])

  if (web) {
    return (
      <p data-settings-row="" className="py-3 text-settings-detail text-muted-foreground">
        {t(
          'settings.customExtensions.recycle.readOnly',
          'To change these project settings, open Orca on the execution host.'
        )}
      </p>
    )
  }

  const save = () => {
    if (enabled === undefined) {
      return
    }
    setSaving(true)
    setError('')
    void window.api.worktrees
      .setRecycleHostEnabled(enabled)
      .then((result) => {
        onStatus(result)
        setEnabled(undefined)
        setSaved(true)
      })
      .catch((failure: unknown) => {
        setError(failure instanceof Error ? failure.message : String(failure))
      })
      .finally(() => setSaving(false))
  }

  const effectiveEnabled = status?.gate === 'enabled'
  const editable = status?.gate === 'enabled' || status?.gate === 'disabled'
  const checked = enabled ?? effectiveEnabled
  return (
    <>
      <SettingsSwitchRow
        label={t(
          'settings.customExtensions.recycle.computerSwitch',
          'Enable recycling on this computer'
        )}
        description={t(
          'settings.customExtensions.recycle.computerDetail',
          'Available for native Windows and macOS Git checkouts on this computer.'
        )}
        checked={checked}
        disabled={!editable || saving}
        onChange={() => {
          setEnabled(!checked)
          setSaved(false)
          setError('')
        }}
      />
      <SettingsRow
        label={t(
          'settings.customExtensions.recycle.computerStatus',
          'Saved status on this computer'
        )}
        description={
          status?.source === 'environment' && editable
            ? t(
                'settings.customExtensions.recycle.inherited',
                'Inherited from the launch environment. A saved computer setting takes precedence.'
              )
            : undefined
        }
        control={
          <span role="status" className="text-settings-detail text-muted-foreground">
            {repositoryRecycleHostGateLabel(t, status && { hostGate: status.gate })}
          </span>
        }
      />
      {editable ? (
        <div data-settings-row="" className="space-y-2 py-3">
          <Button size="sm" disabled={enabled === undefined || saving} onClick={save}>
            {t('settings.customExtensions.recycle.saveComputer', 'Save computer setting')}
          </Button>
          {error ? (
            <p role="alert" className="text-settings-detail text-destructive">
              {error}
            </p>
          ) : saved ? (
            <p role="status" className="text-settings-detail text-muted-foreground">
              {t('settings.customExtensions.recycle.savedComputer', 'Computer setting saved.')}
            </p>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
