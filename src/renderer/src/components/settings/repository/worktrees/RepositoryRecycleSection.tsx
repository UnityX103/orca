import { useEffect, useMemo, useState } from 'react'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  worktreeRecycleSettings,
  type WorktreeRecycleAvailability,
  type WorktreeRecycleRuleSource
} from '../../../../../../shared/worktree/recycle/worktree-recycle-types'
import { useActiveWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { Button } from '../../../ui/button'
import { Checkbox } from '../../../ui/checkbox'
import { RepositoryRecycleConfirmDialog } from './RepositoryRecycleConfirmDialog'
import { SettingsRow } from '../../form-controls/SettingsFormControls'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import {
  estimateRecycleCleanup,
  RepositoryRecycleCleanupDialog,
  type RecycleCleanupConfirmation
} from './RepositoryRecycleCleanupDialog'
import {
  projectWorktreeRecycleActions,
  saveProjectWorktreeRecycleSettings,
  startBackgroundWorkspaceRecycle,
  useIsWorktreeRecycling
} from './project-worktree-recycle-actions'
import type { SettingsSearchEntry } from '../../search/settings-search'
import type { RepositoryRecycleHost } from './repository-recycle-settings'
import { useRepositoryRecyclePool } from './use-repository-recycle-pool'
import { RepositoryRecycleEditor, type RecycleDraft } from './RepositoryRecycleEditor'
import { RepositoryExternalPoolPanel } from './RepositoryExternalPoolPanel'
import { repositoryRecycleHostGateLabel } from './repository-recycle-settings'

export function RepositoryRecycleSection({
  repo,
  host,
  searchEntry
}: {
  repo: Repo
  host: RepositoryRecycleHost
  searchEntry: SettingsSearchEntry
}): React.JSX.Element {
  const [draft, setDraft] = useState<RecycleDraft>({})
  return (
    <SettingsGroup
      id={searchEntry.targetSectionId}
      title={searchEntry.title}
      description={searchEntry.description}
    >
      <RepositoryRecycleControls
        repo={repo}
        host={host}
        draft={draft}
        setDraft={setDraft}
        showScriptEditor
      />
    </SettingsGroup>
  )
}

export function RepositoryRecycleControls({
  repo,
  host,
  draft,
  setDraft,
  showScriptEditor = false
}: {
  repo: Repo
  host: RepositoryRecycleHost
  draft: RecycleDraft
  setDraft: (draft: RecycleDraft) => void
  showScriptEditor?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const active = useActiveWorktree()
  const hostId = host.id
  const environmentId = host.kind === 'runtime' ? host.environmentId : undefined
  const settingsReadOnly = Boolean(environmentId) || isWebClientLocation()
  const hostRevision = useAppStoreKey('settings', (settings) =>
    settingsReadOnly ? undefined : settings?.nativeWorktreeRecycleEnabled
  )
  const actions = useMemo(
    () => projectWorktreeRecycleActions(repo.id, environmentId),
    [repo.id, environmentId]
  )
  const persisted = worktreeRecycleSettings(repo.worktreeRecycle)
  const { pool, selected, setSelected, readPool, readFailed } = useRepositoryRecyclePool(
    repo.id,
    actions,
    persisted,
    host.kind === 'local',
    hostRevision
  )
  const [status, setStatus] = useState<WorktreeRecycleAvailability | null>()
  const savedSettings = repo.worktreeRecycle
  useEffect(() => {
    let live = true
    void actions.readAvailability().then(
      (result) => {
        if (live) {
          setStatus(result)
        }
      },
      () => {
        if (live) {
          setStatus(null)
        }
      }
    )
    return () => {
      live = false
    }
  }, [actions, hostRevision, savedSettings])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [rule, setRule] = useState<WorktreeRecycleRuleSource>()
  const [target, setTarget] = useState<{ worktreeId: string; expectedInstanceId: string }>()
  const [confirmCleanup, setConfirmCleanup] = useState<RecycleCleanupConfirmation>()
  const activeRecycling = useIsWorktreeRecycling(active?.id)

  const trackAction = (action: Promise<unknown>): void => {
    setBusy(true)
    setError('')
    void action
      .catch((failure: unknown) => {
        setError(failure instanceof Error ? failure.message : String(failure))
      })
      .finally(() => setBusy(false))
  }
  const runBackgroundRecycle = (
    recycleTarget: { worktreeId: string; expectedInstanceId: string },
    recycleRule: WorktreeRecycleRuleSource
  ) =>
    startBackgroundWorkspaceRecycle({
      repoId: repo.id,
      hostId,
      environmentId,
      target: recycleTarget,
      rule: recycleRule,
      workspaceLabel: active?.displayName || undefined,
      onSettled: () => void readPool().catch(() => {})
    })
  const openRecycleDialog = async () => {
    const expectedInstanceId = active?.instanceId
    if (!expectedInstanceId) {
      return
    }
    const resolved = await actions.readRule()
    if (!resolved) {
      throw new Error(
        t(
          'components.settings.repository.recycle.missingRule',
          'Configure paths or a recycle script first.'
        )
      )
    }
    const nextTarget = { worktreeId: active.id, expectedInstanceId }
    if (resolved.source === 'yaml' && repo.worktreeRecycleApprovedRuleHash !== resolved.hash) {
      setRule(resolved)
      setTarget(nextTarget)
      return
    }
    runBackgroundRecycle(nextTarget, resolved)
  }
  const reconcileEntry = async (id: string, generation: number) => {
    await actions.reconcile({ id, generation }).finally(readPool)
  }
  const confirmRecycle = () => {
    if (!target || !rule || isWebClientLocation()) {
      return
    }
    setTarget(undefined)
    setError('')
    runBackgroundRecycle(target, rule)
  }
  const confirmEviction = async () => {
    if (!confirmCleanup || confirmCleanup.preview !== pool?.preview) {
      return
    }
    const result = await actions
      .evict({
        repoId: repo.id,
        selected: confirmCleanup.selected,
        preview: confirmCleanup.preview
      })
      .finally(() => {
        setConfirmCleanup(undefined)
        return readPool()
      })
    if (result.failures.length) {
      setError(result.failures.map(({ path, reason }) => `${path} — ${reason}`).join('\n'))
    }
  }
  const controlsEnabled = status?.hostGate === 'enabled' && pool?.available === true && !readFailed
  const actionsEnabled = controlsEnabled && !isWebClientLocation()
  const canRecycle =
    actionsEnabled &&
    pool?.enabled &&
    active?.repoId === repo.id &&
    (active.hostId ?? LOCAL_EXECUTION_HOST_ID) === hostId &&
    active.path !== repo.path &&
    !active.isArchived &&
    !active.taskFolderRoot &&
    Boolean(active.instanceId)
  const label = t('components.settings.repository.recycle.action', 'Recycle workspace')
  const projectStatus = !status
    ? repositoryRecycleHostGateLabel(t, status)
    : !status.projectEnabled
      ? t('settings.customExtensions.recycle.disabled', 'Off')
      : status.idleLimit === 0
        ? t(
            'settings.customExtensions.recycle.paused',
            'Recycling and reuse paused (idle limit: 0)'
          )
        : status.hostGate === 'enabled'
          ? t('settings.customExtensions.recycle.enabled', 'Enabled')
          : t(
              'settings.customExtensions.recycle.inactiveHost',
              'Enabled in project, inactive on host'
            )
  const saving = draft.result === 'saving'
  return (
    <>
      <SettingsRow
        label={t('settings.customExtensions.recycle.hostGate', 'Project execution host')}
        control={
          <span role="status" className="text-settings-detail text-muted-foreground">
            {repositoryRecycleHostGateLabel(t, status)}
          </span>
        }
      />
      <SettingsRow
        label={t('settings.customExtensions.recycle.projectStatus', 'Saved project status')}
        description={
          settingsReadOnly
            ? t(
                'settings.customExtensions.recycle.readOnly',
                'To change these project settings, open Orca on the execution host.'
              )
            : status?.hostGate === 'disabled'
              ? t(
                  'settings.customExtensions.recycle.enableFirst',
                  'Enable recycling for this computer in Custom Extensions to edit the project.'
                )
              : undefined
        }
        control={
          <span role="status" className="text-settings-detail text-muted-foreground">
            {projectStatus}
          </span>
        }
      />
      {!settingsReadOnly || status ? (
        <RepositoryRecycleEditor
          persisted={
            settingsReadOnly && status
              ? { ...persisted, enabled: status.projectEnabled, idleLimit: status.idleLimit }
              : persisted
          }
          draft={draft}
          setDraft={setDraft}
          status={status ?? undefined}
          disabled={!controlsEnabled || settingsReadOnly || busy || saving}
          readOnly={settingsReadOnly}
          showScriptEditor={showScriptEditor && !settingsReadOnly}
          onSave={async (settings) => {
            if (host.kind !== 'local' || settingsReadOnly) {
              return
            }
            await saveProjectWorktreeRecycleSettings(repo.id, settings)
            void readPool().catch(() => {})
          }}
        />
      ) : null}
      {readFailed ? (
        <p data-settings-row="" role="alert" className="py-3 text-settings-detail text-destructive">
          {t(
            'settings.customExtensions.recycle.poolUnavailable',
            'Could not read the idle checkout pool.'
          )}
        </p>
      ) : null}
      {canRecycle && active?.instanceId ? (
        <div data-settings-row="" className="py-3">
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || saving || activeRecycling}
            onClick={() => trackAction(openRecycleDialog())}
          >
            {activeRecycling
              ? t('components.settings.repository.recycle.recycling', 'Recycling…')
              : label}
          </Button>
        </div>
      ) : null}
      {pool && pool.directories.length > 0 ? (
        <div data-settings-row="" className="space-y-2 py-3">
          {pool.excess > 0 ? (
            <p role="status" className="text-settings-detail text-muted-foreground">
              {actionsEnabled
                ? t(
                    'settings.customExtensions.recycle.excess',
                    'Idle checkouts over the limit: {{excess}}. Review selected directories to remove them. Saving settings leaves directories on disk.',
                    { excess: pool.excess }
                  )
                : t(
                    'settings.customExtensions.recycle.excessReadOnly',
                    'Idle checkouts over the limit: {{excess}}.',
                    { excess: pool.excess }
                  )}
            </p>
          ) : null}
          {pool.directories.map((row) => (
            <div key={row.id} className="flex items-start gap-2">
              {actionsEnabled && pool.excess > 0 && row.state === 'idle' ? (
                <Checkbox
                  checked={selected.some((pick) => pick.id === row.id)}
                  disabled={busy || saving}
                  onCheckedChange={(checked) =>
                    setSelected((current) =>
                      checked === true
                        ? [...current, { id: row.id, generation: row.generation }]
                        : current.filter((pick) => pick.id !== row.id)
                    )
                  }
                />
              ) : null}
              <span className="min-w-0 break-all">
                <span className="block font-mono text-xs">{row.path}</span>
                {row.diagnostic ? (
                  <span className="block text-settings-detail text-muted-foreground">
                    {row.diagnostic}
                  </span>
                ) : null}
              </span>
              {row.state === 'pending' && actionsEnabled ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || saving}
                  onClick={() => trackAction(reconcileEntry(row.id, row.generation))}
                >
                  {t('components.settings.repository.recycle.recheck', 'Recheck')}
                </Button>
              ) : null}
            </div>
          ))}
          {actionsEnabled && pool.excess > 0 ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || saving || selected.length !== pool.excess}
              onClick={() => {
                const confirmation = {
                  preview: pool.preview,
                  selected,
                  paths: pool.directories
                    .filter((row) => selected.some((pick) => pick.id === row.id))
                    .map((row) => row.path)
                }
                setConfirmCleanup(confirmation)
                void estimateRecycleCleanup(actions.readPool, confirmation)
                  .catch(() => null)
                  .then((estimatedBytes) => {
                    setConfirmCleanup((current) =>
                      current === confirmation ? { ...current, estimatedBytes } : current
                    )
                  })
              }}
            >
              {t('components.settings.repository.recycle.review', 'Review selected directories')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="py-3 text-settings-detail text-destructive">
          {error}
        </p>
      ) : null}
      <RepositoryExternalPoolPanel
        repo={repo}
        externalPools={pool?.externalPools}
        readOnly={settingsReadOnly || host.kind !== 'local'}
        disabled={!controlsEnabled || settingsReadOnly || busy || saving}
        onSaveSettings={async (settings) => {
          if (host.kind !== 'local' || settingsReadOnly) {
            return
          }
          await saveProjectWorktreeRecycleSettings(repo.id, settings)
        }}
        onBindExternalPool={actions.bindExternalPool}
        onEvictExternal={actions.evict}
        onPrepareEject={actions.prepareEject}
        onRefreshPool={readPool}
      />
      <RepositoryRecycleConfirmDialog
        open={Boolean(target) && actionsEnabled}
        rule={rule}
        busy={busy || saving}
        error={error}
        onCancel={() => setTarget(undefined)}
        onConfirm={confirmRecycle}
      />
      {pool && actionsEnabled ? (
        <RepositoryRecycleCleanupDialog
          confirmation={confirmCleanup}
          preview={pool.preview}
          busy={busy}
          onCancel={() => setConfirmCleanup(undefined)}
          onConfirm={() => trackAction(confirmEviction())}
        />
      ) : null}
    </>
  )
}
