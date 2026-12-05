import { useMemo, useState } from 'react'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  worktreeRecycleSettings,
  type WorktreeRecycleRuleSource,
  type WorktreeRecycleSettings
} from '../../../../../../shared/worktree/recycle/worktree-recycle-types'
import { useActiveWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { useTranslate } from '@/i18n/use-translate'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { Button } from '../../../ui/button'
import { Checkbox } from '../../../ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { Switch } from '../../../ui/switch'
import { Textarea } from '../../../ui/textarea'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import {
  estimateRecycleCleanup,
  RepositoryRecycleCleanupDialog,
  type RecycleCleanupConfirmation
} from './RepositoryRecycleCleanupDialog'
import {
  projectWorktreeRecycleActions,
  purgeRecycledWorkspaceState,
  saveProjectWorktreeRecycleSettings
} from './project-worktree-recycle-actions'
import type { SettingsSearchEntry } from '../../search/settings-search'
import type { RepositoryRecycleHost } from './repository-recycle-settings'
import {
  RepositoryRecycleNotice,
  UnavailableRepositoryRecycleGroup
} from './RecycleHostInstructions'
import { useRepositoryRecyclePool } from './use-repository-recycle-pool'

export function RepositoryRecycleSection({
  repo,
  host,
  searchEntry
}: {
  repo: Repo
  host: RepositoryRecycleHost
  searchEntry: SettingsSearchEntry
}): React.JSX.Element {
  const t = useTranslate()
  const active = useActiveWorktree()
  const hostId = host.id
  const environmentId = host.kind === 'runtime' ? host.environmentId : undefined
  const actions = useMemo(
    () => projectWorktreeRecycleActions(repo.id, environmentId),
    [repo.id, environmentId]
  )
  const settingsReadOnly = Boolean(environmentId) || isWebClientLocation()
  const persisted = worktreeRecycleSettings(repo.worktreeRecycle)
  const [draft, setDraft] = useState<
    Partial<Omit<WorktreeRecycleSettings, 'idleLimit'> & { limit: string }>
  >({})
  const { limit, ...settings } = {
    ...persisted,
    limit: String(persisted.idleLimit),
    ...(settingsReadOnly ? {} : draft)
  }
  const { pool, selected, setSelected, readPool, readFailed } = useRepositoryRecyclePool(
    repo.id,
    actions,
    persisted,
    host.kind === 'local'
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [rule, setRule] = useState<WorktreeRecycleRuleSource>()
  const [target, setTarget] = useState<{ worktreeId: string; expectedInstanceId: string }>()
  const [confirmCleanup, setConfirmCleanup] = useState<RecycleCleanupConfirmation>()

  if (!pool?.available && !pool?.directories.length) {
    return (
      <UnavailableRepositoryRecycleGroup
        entry={searchEntry}
        state={readFailed ? 'unknown' : pool ? 'unavailable' : 'checking'}
      />
    )
  }

  const run = (action: () => Promise<void>): void => {
    setBusy(true)
    setError('')
    void action()
      .catch((failure: unknown) => {
        setError(failure instanceof Error ? failure.message : String(failure))
      })
      .finally(() => setBusy(false))
  }
  const idleLimit = Number(limit)
  const validLimit = /^\d+$/.test(limit) && Number.isSafeInteger(idleLimit)
  const saveRecycleSettings = (): void => {
    setBusy(true)
    setError('')
    void saveProjectWorktreeRecycleSettings(repo.id, { ...settings, idleLimit })
      .then(() => {
        setDraft({})
        return readPool()
      })
      .catch((failure: unknown) => {
        setError(failure instanceof Error ? failure.message : String(failure))
      })
      .finally(() => setBusy(false))
  }
  const canRecycle =
    pool.available &&
    pool.enabled &&
    active?.repoId === repo.id &&
    (active.hostId ?? LOCAL_EXECUTION_HOST_ID) === hostId &&
    active.path !== repo.path &&
    !active.isArchived &&
    Boolean(active.instanceId)
  const label = t('components.settings.repository.recycle.action', 'Recycle workspace')
  return (
    <SettingsGroup
      id={searchEntry.targetSectionId}
      title={searchEntry.title}
      description={searchEntry.description}
    >
      <RepositoryRecycleNotice available={pool.available} readOnly={settingsReadOnly} />
      <div data-settings-row="" className="space-y-3 py-3">
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="repo-recycle-enabled">
            {t('components.settings.repository.recycle.enabled', 'Reuse idle worktrees')}
          </Label>
          <Switch
            id="repo-recycle-enabled"
            checked={settings.enabled}
            disabled={busy || !pool.available || settingsReadOnly}
            onCheckedChange={(enabled) => setDraft({ ...draft, enabled })}
          />
        </div>
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="repo-recycle-limit">
            {t('components.settings.repository.recycle.limit', 'Idle limit (0 pauses recycling)')}
          </Label>
          <Input
            id="repo-recycle-limit"
            type="number"
            min={0}
            step={1}
            value={limit}
            aria-invalid={!validLimit}
            className="w-24"
            disabled={busy || !pool.available || settingsReadOnly}
            onChange={(event) => setDraft({ ...draft, limit: event.currentTarget.value })}
          />
        </div>
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="repo-recycle-order">
            {t('components.settings.repository.recycle.order', 'Delete first when over the limit')}
          </Label>
          <Select
            value={settings.cleanupOrder}
            disabled={busy || !pool.available || settingsReadOnly}
            onValueChange={(value) =>
              setDraft({ ...draft, cleanupOrder: value === 'newest' ? 'newest' : 'oldest' })
            }
          >
            <SelectTrigger id="repo-recycle-order" size="sm">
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
        </div>
        <div className="space-y-1">
          <Label htmlFor="repo-recycle-script">
            {t('components.settings.repository.recycle.script', 'Local recycle script')}
          </Label>
          <p className="text-settings-detail text-muted-foreground">
            {t(
              'components.settings.repository.recycle.scriptDetail',
              'Print a JSON object with keep and clean path lists. Leave blank to read scripts.recycle from orca.yaml.'
            )}
          </p>
          <Textarea
            id="repo-recycle-script"
            variant="code"
            value={settings.ruleScript}
            disabled={busy || !pool.available || settingsReadOnly}
            onChange={(event) => setDraft({ ...draft, ruleScript: event.currentTarget.value })}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={busy || !validLimit || !pool.available || settingsReadOnly}
            onClick={saveRecycleSettings}
          >
            {t('components.settings.repository.recycle.save', 'Save settings')}
          </Button>
          {canRecycle && active?.instanceId ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                const expectedInstanceId = active.instanceId
                if (expectedInstanceId) {
                  run(async () => {
                    const resolved = await actions.readRule()
                    if (!resolved) {
                      throw new Error(
                        t(
                          'components.settings.repository.recycle.missingRule',
                          'Configure a recycle script first.'
                        )
                      )
                    }
                    setRule(resolved)
                    setTarget({ worktreeId: active.id, expectedInstanceId })
                  })
                }
              }}
            >
              {label}
            </Button>
          ) : null}
        </div>
      </div>
      {pool.directories.length > 0 ? (
        <div data-settings-row="" className="space-y-2 py-3">
          {pool.directories.map((row) => (
            <div key={row.id} className="flex items-start gap-2">
              {pool.excess > 0 && row.state === 'idle' ? (
                <Checkbox
                  checked={selected.some((pick) => pick.id === row.id)}
                  disabled={busy}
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
              {row.state === 'pending' && pool.available ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await actions
                        .reconcile({ id: row.id, generation: row.generation })
                        .finally(readPool)
                    })
                  }
                >
                  {t('components.settings.repository.recycle.recheck', 'Recheck')}
                </Button>
              ) : null}
            </div>
          ))}
          {pool.excess > 0 ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !pool.available || selected.length !== pool.excess}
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
      <Dialog
        open={Boolean(target)}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setTarget(undefined)
          }
        }}
      >
        <DialogContent surface="security" scrollable>
          <DialogHeader>
            <DialogTitle>{label}</DialogTitle>
            <DialogDescription>
              {t(
                'components.settings.repository.recycle.confirm',
                'Run the project rule and delete the files it lists. The current branch and declared caches stay on disk.'
              )}
            </DialogDescription>
          </DialogHeader>
          {rule?.source === 'yaml' ? (
            <pre className="whitespace-pre-wrap break-all rounded-md border p-3 font-mono text-xs">
              {rule.script}
            </pre>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={() => setTarget(undefined)}>
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button
              disabled={busy || !target}
              onClick={() =>
                run(async () => {
                  if (!target) {
                    return
                  }
                  const approvedRuleHash = rule?.source === 'yaml' ? rule.hash : undefined
                  if (approvedRuleHash) {
                    await actions.approveRule(approvedRuleHash)
                  }
                  await actions.recycle({ ...target, approvedRuleHash })
                  purgeRecycledWorkspaceState(hostId, target)
                  setTarget(undefined)
                  await readPool()
                })
              }
            >
              {label}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <RepositoryRecycleCleanupDialog
        confirmation={confirmCleanup}
        preview={pool.preview}
        busy={busy}
        onCancel={() => setConfirmCleanup(undefined)}
        onConfirm={() =>
          run(async () => {
            if (!confirmCleanup || confirmCleanup.preview !== pool.preview) {
              return
            }
            const request = {
              repoId: repo.id,
              selected: confirmCleanup.selected,
              preview: confirmCleanup.preview
            }
            const result = await actions.evict(request).finally(() => {
              setConfirmCleanup(undefined)
              return readPool()
            })
            if (result.failures.length) {
              setError(result.failures.map(({ path, reason }) => `${path} — ${reason}`).join('\n'))
            }
          })
        }
      />
    </SettingsGroup>
  )
}
