import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  WORKTREE_RECYCLE_EXTERNAL_IDLE_LIMIT_DEFAULT,
  worktreeRecycleSettings,
  type WorktreePoolSelection,
  type WorktreePoolStatus,
  type WorktreeRecycleSettings
} from '../../../../../../shared/worktree/recycle/worktree-recycle-types'
import type {
  BindExternalPoolRequest,
  BindExternalPoolResult,
  PrepareEjectRequest,
  PrepareEjectResult
} from '../../../../../../shared/worktree/recycle/worktree-prepare-eject-types'
import { Button } from '../../../ui/button'
import { Checkbox } from '../../../ui/checkbox'
import { Input } from '../../../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { SettingsRow, SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { PrepareEjectDialog } from './PrepareEjectDialog'

export function RepositoryExternalPoolPanel({
  repo,
  externalPools,
  readOnly,
  disabled,
  onSaveSettings,
  onBindExternalPool,
  onEvictExternal,
  onPrepareEject,
  onRefreshPool
}: {
  repo: Repo
  externalPools?: WorktreePoolStatus[]
  readOnly: boolean
  disabled: boolean
  onSaveSettings: (settings: WorktreeRecycleSettings) => Promise<void>
  onBindExternalPool: (request: BindExternalPoolRequest) => Promise<BindExternalPoolResult>
  onEvictExternal: (args: {
    repoId: string
    selected: WorktreePoolSelection[]
    preview: string
  }) => Promise<{ failures: { path: string; reason: string }[] }>
  onPrepareEject: (request: PrepareEjectRequest) => Promise<PrepareEjectResult>
  onRefreshPool: () => Promise<void>
}): React.JSX.Element | null {
  const t = useTranslate()
  const persisted = worktreeRecycleSettings(repo.worktreeRecycle)
  const ext = persisted.externalPool
  const poolStatus = externalPools?.[0]
  const [mountPath, setMountPath] = useState('')
  const [rootPath, setRootPath] = useState('')
  const [bindLimit, setBindLimit] = useState(String(WORKTREE_RECYCLE_EXTERNAL_IDLE_LIMIT_DEFAULT))
  const [extLimitDraft, setExtLimitDraft] = useState(
    String(ext?.idleLimit ?? WORKTREE_RECYCLE_EXTERNAL_IDLE_LIMIT_DEFAULT)
  )
  const [selected, setSelected] = useState<WorktreePoolSelection[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [ejectOpen, setEjectOpen] = useState(false)

  // Clear stale selections whenever the pool identity, slot count, or directory generations change.
  const selectionFence = poolStatus
    ? `${poolStatus.poolKey ?? ''}:${poolStatus.limit}:${poolStatus.directories.map((d) => `${d.id}:${d.generation}`).join(',')}`
    : ''
  useEffect(() => {
    setSelected(poolStatus?.suggested ?? [])
  }, [selectionFence, poolStatus?.suggested])

  useEffect(() => {
    if (ext) {
      setExtLimitDraft(String(ext.idleLimit))
    }
  }, [ext?.idleLimit, ext])

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (failure: unknown) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }

  const handleBind = () =>
    runAction(async () => {
      const parsedLimit = Number(bindLimit)
      if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1) {
        throw new Error(
          t(
            'settings.customExtensions.recycle.external.invalidPositiveLimit',
            'Enter a positive whole number for the external idle limit.'
          )
        )
      }
      await onBindExternalPool({
        repoId: repo.id,
        mountPath: mountPath.trim(),
        rootPath: rootPath.trim(),
        idleLimit: parsedLimit
      })
      setMountPath('')
      setRootPath('')
      await onRefreshPool()
    })

  const handleSaveExternalUpdates = (patch: Partial<NonNullable<typeof ext>>) =>
    runAction(async () => {
      if (!ext) {
        return
      }
      await onSaveSettings({
        ...persisted,
        externalPool: { ...ext, ...patch }
      })
      await onRefreshPool()
    })

  const handleEvict = () =>
    runAction(async () => {
      if (!poolStatus || selected.length === 0) {
        return
      }
      const preview = JSON.stringify([
        poolStatus.poolKey ?? 'local',
        poolStatus.limit,
        poolStatus.excess,
        poolStatus.suggested.map(({ id, generation }) => ({ id, generation })),
        poolStatus.directories
          .filter((row) => row.state === 'idle')
          .map(({ id, generation }) => [id, generation])
          .sort()
      ])
      const res = await onEvictExternal({ repoId: repo.id, selected, preview })
      await onRefreshPool()
      if (res.failures.length > 0) {
        setError(res.failures.map(({ path, reason }) => `${path} — ${reason}`).join('\n'))
      }
    })

  return (
    <div data-settings-row="" className="space-y-3 border-t border-border/60 pt-3">
      <div className="space-y-1">
        <div className="text-sm font-medium">
          {t(
            'settings.customExtensions.recycle.external.title',
            'External APFS recycle pool (macOS)'
          )}
        </div>
        <p className="text-settings-detail text-muted-foreground">
          {t(
            'settings.customExtensions.recycle.external.cacheNotice',
            'Defaults: external idle limit 5, local fallback idle limit 2. Evicting an excess slot permanently deletes that slot directory including caches such as Library.'
          )}
        </p>
      </div>

      {ext ? (
        <>
          <SettingsSwitchRow
            label={t(
              'settings.customExtensions.recycle.external.enabled',
              'Prefer bound external APFS pool when online'
            )}
            checked={ext.enabled}
            disabled={disabled || readOnly || busy}
            onChange={() => void handleSaveExternalUpdates({ enabled: !ext.enabled })}
          />
          <SettingsRow
            label={t('settings.customExtensions.recycle.external.poolId', 'Bound pool')}
            description={`${ext.mountPath} → ${ext.rootPath}`}
            control={<span className="font-mono text-xs text-muted-foreground">{ext.poolId}</span>}
          />
          <SettingsRow
            label={t(
              'settings.customExtensions.recycle.external.idleLimit',
              'External maximum idle checkouts'
            )}
            control={
              <div className="flex items-center gap-2">
                <Input
                  className="w-20"
                  inputMode="numeric"
                  value={extLimitDraft}
                  disabled={disabled || readOnly || busy}
                  onChange={(event) => setExtLimitDraft(event.currentTarget.value)}
                />
                {!readOnly ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={disabled || busy}
                    onClick={() => {
                      const next = Number(extLimitDraft)
                      if (Number.isSafeInteger(next) && next >= 1) {
                        void handleSaveExternalUpdates({ idleLimit: next })
                      }
                    }}
                  >
                    {t('components.settings.repository.recycle.save', 'Save settings')}
                  </Button>
                ) : null}
              </div>
            }
          />
          <SettingsRow
            label={t(
              'settings.customExtensions.recycle.external.cleanupOrder',
              'External eviction order'
            )}
            control={
              <Select
                disabled={disabled || readOnly || busy}
                value={ext.cleanupOrder ?? persisted.cleanupOrder}
                onValueChange={(value) =>
                  void handleSaveExternalUpdates({
                    cleanupOrder: value === 'newest' ? 'newest' : 'oldest'
                  })
                }
              >
                <SelectTrigger size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="oldest">
                    {t('components.settings.repository.recycle.oldest', 'Oldest directory')}
                  </SelectItem>
                  <SelectItem value="newest">
                    {t('components.settings.repository.recycle.newest', 'Newest directory')}
                  </SelectItem>
                </SelectContent>
              </Select>
            }
          />
          {!readOnly ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => setEjectOpen(true)}
              >
                {t(
                  'settings.customExtensions.recycle.prepareEject.trigger',
                  'Leave desk / Prepare eject'
                )}
              </Button>
            </div>
          ) : null}
          {poolStatus && poolStatus.directories.length > 0 ? (
            <div className="space-y-2 rounded-md border p-3">
              <div className="text-xs font-medium">
                {t(
                  'settings.customExtensions.recycle.external.slotsHeading',
                  'External idle & pending slots ({{count}} / limit {{limit}})',
                  { count: poolStatus.directories.length, limit: poolStatus.limit }
                )}
              </div>
              {poolStatus.directories.map((row) => (
                <div key={row.id} className="flex items-start gap-2 text-xs">
                  {!readOnly && poolStatus.excess > 0 && row.state === 'idle' ? (
                    <Checkbox
                      checked={selected.some((pick) => pick.id === row.id)}
                      disabled={busy}
                      onCheckedChange={(checked) =>
                        setSelected((current) =>
                          checked === true
                            ? [
                                ...current,
                                {
                                  poolKey: poolStatus.poolKey,
                                  id: row.id,
                                  generation: row.generation
                                }
                              ]
                            : current.filter((pick) => pick.id !== row.id)
                        )
                      }
                    />
                  ) : null}
                  <span className="min-w-0 break-all font-mono">
                    {row.path}
                    {row.diagnostic ? (
                      <span className="block font-sans text-muted-foreground">
                        {row.diagnostic}
                      </span>
                    ) : null}
                  </span>
                </div>
              ))}
              {!readOnly && poolStatus.excess > 0 ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || selected.length !== poolStatus.excess}
                  onClick={() => void handleEvict()}
                >
                  {t(
                    'settings.customExtensions.recycle.external.evictSelected',
                    'Evict selected external slots'
                  )}
                </Button>
              ) : null}
            </div>
          ) : null}
        </>
      ) : !readOnly ? (
        <div className="space-y-2 rounded-md border p-3">
          <Input
            value={mountPath}
            disabled={disabled || busy}
            placeholder={t(
              'settings.customExtensions.recycle.external.mountPathPlaceholder',
              'External APFS mount path (e.g. /Volumes/WorkSSD)'
            )}
            onChange={(event) => setMountPath(event.currentTarget.value)}
          />
          <Input
            value={rootPath}
            disabled={disabled || busy}
            placeholder={t(
              'settings.customExtensions.recycle.external.rootPathPlaceholder',
              'Empty dedicated pool directory on that volume'
            )}
            onChange={(event) => setRootPath(event.currentTarget.value)}
          />
          <div className="flex items-center gap-2">
            <Input
              className="w-24"
              inputMode="numeric"
              value={bindLimit}
              disabled={disabled || busy}
              onChange={(event) => setBindLimit(event.currentTarget.value)}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={disabled || busy || !mountPath.trim() || !rootPath.trim()}
              onClick={() => void handleBind()}
            >
              {t(
                'settings.customExtensions.recycle.external.bindButton',
                'Bind external APFS pool'
              )}
            </Button>
          </div>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-settings-detail text-destructive">
          {error}
        </p>
      ) : null}

      <PrepareEjectDialog
        open={ejectOpen}
        repoId={repo.id}
        runPrepareEject={onPrepareEject}
        onClose={() => setEjectOpen(false)}
        onCompleted={() => void onRefreshPool()}
      />
    </div>
  )
}
