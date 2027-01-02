import { useId } from 'react'
import { Plus, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type {
  WorktreeRecycleAvailability,
  WorktreeRecycleSettings
} from '../../../../../../shared/worktree/recycle/worktree-recycle-types'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { Textarea } from '../../../ui/textarea'
import { SettingsRow, SettingsSwitchRow } from '../../form-controls/SettingsFormControls'

type PathRow = { id: string; value: string }
type PathLists = Record<'keep' | 'clean', PathRow[]>
export type RecycleEdits = Partial<
  Pick<WorktreeRecycleSettings, 'enabled' | 'cleanupOrder' | 'ruleScript'> & {
    limit: string
    paths: PathLists
    usePaths: boolean
  }
>
export type RecycleDraft = {
  edits?: RecycleEdits
  result?: 'saving' | 'saved' | 'error'
  error?: string
}

function recyclePathRows(paths: WorktreeRecycleSettings['paths']): PathLists {
  const rows = (values: string[] = []) =>
    values.map((value, index) => ({ id: String(index), value }))
  return { keep: rows(paths?.keep), clean: rows(paths?.clean) }
}

function RecyclePathList({
  label,
  rows,
  onChange,
  disabled,
  readOnly
}: {
  label: string
  rows: PathRow[]
  onChange: (rows: PathRow[]) => void
  disabled: boolean
  readOnly: boolean
}) {
  const t = useTranslate()
  const id = useId()
  return (
    <div data-settings-row="" className="space-y-2 py-3" role="group" aria-labelledby={id}>
      <div className="flex items-center justify-between gap-2">
        <Label id={id}>{label}</Label>
        {readOnly ? null : (
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => onChange([...rows, { id: createNonSecureContextUuid(), value: '' }])}
          >
            <Plus />
            {t('settings.customExtensions.recycle.addPath', 'Add path')}
          </Button>
        )}
      </div>
      {rows.map(({ id: rowId, value }, index) => (
        <div key={rowId} className="flex items-center gap-2">
          <Input
            aria-label={`${label} ${index + 1}`}
            value={value}
            disabled={disabled}
            variant="code"
            onChange={(event) =>
              onChange(
                rows.map((row) =>
                  row.id === rowId ? { ...row, value: event.currentTarget.value } : row
                )
              )
            }
          />
          {readOnly ? null : (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`${t('settings.customExtensions.recycle.removePath', 'Remove path')} ${label} ${index + 1}`}
              disabled={disabled}
              onClick={() => onChange(rows.filter((row) => row.id !== rowId))}
            >
              <X />
            </Button>
          )}
        </div>
      ))}
    </div>
  )
}

export function RepositoryRecycleEditor({
  persisted,
  draft,
  setDraft,
  status,
  disabled,
  readOnly,
  showScriptEditor,
  onSave
}: {
  persisted: WorktreeRecycleSettings
  draft: RecycleDraft
  setDraft: (draft: RecycleDraft) => void
  status?: WorktreeRecycleAvailability
  disabled: boolean
  readOnly: boolean
  showScriptEditor: boolean
  onSave: (settings: WorktreeRecycleSettings) => Promise<void>
}) {
  const t = useTranslate()
  const id = useId()
  const edits = draft.edits ?? {}
  const enabled = edits.enabled ?? persisted.enabled
  const limit = edits.limit ?? String(persisted.idleLimit)
  const cleanupOrder = edits.cleanupOrder ?? persisted.cleanupOrder
  const ruleScript = edits.ruleScript ?? persisted.ruleScript
  const paths = edits.paths ?? recyclePathRows(persisted.paths)
  const usePaths = edits.usePaths ?? persisted.paths !== undefined
  const fallback = status?.scriptFallback
  const source =
    persisted.paths !== undefined
      ? t('settings.customExtensions.recycle.pathsMode', 'Declared paths')
      : fallback === 'local'
        ? t('settings.customExtensions.recycle.sourceLocal', 'Local recycle script')
        : fallback === 'yaml'
          ? t('settings.customExtensions.recycle.sourceYaml', 'Repository orca.yaml script')
          : fallback === 'none'
            ? t('settings.customExtensions.recycle.sourceNone', 'No rule configured')
            : t('settings.customExtensions.recycle.unknown', 'Status unavailable')
  const edit = (change: RecycleEdits) => setDraft({ edits: { ...edits, ...change } })
  const idleLimit = Number(limit)
  const validLimit = /^\d+$/.test(limit) && Number.isSafeInteger(idleLimit)
  const save = async () => {
    setDraft({ edits, result: 'saving' })
    try {
      await onSave({
        enabled,
        idleLimit,
        cleanupOrder,
        ruleScript,
        ...(persisted.externalPool ? { externalPool: persisted.externalPool } : {}),
        ...(usePaths
          ? {
              paths: {
                keep: paths.keep.map(({ value }) => value),
                clean: paths.clean.map(({ value }) => value)
              }
            }
          : {})
      })
      setDraft({ result: 'saved' })
    } catch (error) {
      setDraft({
        edits,
        result: 'error',
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  return (
    <>
      <SettingsSwitchRow
        label={t('components.settings.repository.recycle.enabled', 'Reuse idle worktrees')}
        checked={enabled}
        disabled={disabled}
        onChange={() => edit({ enabled: !enabled })}
      />
      <SettingsRow
        htmlFor={`${id}-limit`}
        label={t('components.settings.repository.recycle.limit', 'Maximum idle checkouts')}
        description={t(
          'settings.customExtensions.recycle.idleDetail',
          'Default: 2. Use 0 to pause both recycling and reuse. Existing idle checkouts stay on disk. Active workspaces do not count toward this limit.'
        )}
        control={
          <Input
            id={`${id}-limit`}
            className="w-20"
            inputMode="numeric"
            aria-invalid={!validLimit}
            value={limit}
            disabled={disabled}
            onChange={(event) => edit({ limit: event.currentTarget.value })}
          />
        }
      />
      <SettingsRow
        htmlFor={`${id}-order`}
        label={t(
          'components.settings.repository.recycle.order',
          'Delete first when over the limit'
        )}
        control={
          <Select
            disabled={disabled}
            value={cleanupOrder}
            onValueChange={(value) =>
              edit({ cleanupOrder: value === 'newest' ? 'newest' : 'oldest' })
            }
          >
            <SelectTrigger id={`${id}-order`} size="sm">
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
      <SettingsRow
        htmlFor={`${id}-mode`}
        label={t('settings.customExtensions.recycle.ruleMode', 'Recycle rule')}
        description={t(
          'settings.customExtensions.recycle.currentSource',
          'Saved source: {{source}}',
          { source }
        )}
        control={
          <Select
            disabled={disabled}
            value={usePaths ? 'paths' : 'legacy'}
            onValueChange={(value) => edit({ usePaths: value === 'paths' })}
          >
            <SelectTrigger id={`${id}-mode`} size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="paths">
                {t('settings.customExtensions.recycle.pathsMode', 'Declared paths')}
              </SelectItem>
              <SelectItem value="legacy">
                {t(
                  'settings.customExtensions.recycle.legacyMode',
                  'Use existing script if configured'
                )}
              </SelectItem>
            </SelectContent>
          </Select>
        }
      />
      <p data-settings-row="" className="py-3 text-settings-detail text-muted-foreground">
        {usePaths
          ? t(
              'settings.customExtensions.recycle.pathDetail',
              'Use paths relative to the checkout, such as cache/build. A folder includes its contents. Empty lists allow only a clean checkout with no extra files. Saved paths take precedence over existing scripts, which remain unchanged.'
            )
          : t(
              'settings.customExtensions.recycle.legacyDetail',
              'A local script takes precedence over the repository script. Repository scripts still require review and approval at recycle time.'
            )}
      </p>
      {usePaths ? (
        <>
          <RecyclePathList
            label={t('settings.customExtensions.recycle.keepPaths', 'Keep paths')}
            rows={paths.keep}
            disabled={disabled}
            readOnly={readOnly}
            onChange={(keep) => edit({ paths: { ...paths, keep } })}
          />
          <RecyclePathList
            label={t('settings.customExtensions.recycle.cleanPaths', 'Clean paths')}
            rows={paths.clean}
            disabled={disabled}
            readOnly={readOnly}
            onChange={(clean) => edit({ paths: { ...paths, clean } })}
          />
        </>
      ) : showScriptEditor ? (
        <div data-settings-row="" className="space-y-2 py-3">
          <Label htmlFor={`${id}-script`}>
            {t('components.settings.repository.recycle.script', 'Local recycle script')}
          </Label>
          <p className="text-settings-detail text-muted-foreground">
            {t(
              'components.settings.repository.recycle.scriptDetail',
              'Print a JSON object with keep and clean path lists. Leave blank to read scripts.recycle from orca.yaml.'
            )}
          </p>
          <Textarea
            id={`${id}-script`}
            variant="code"
            value={ruleScript}
            disabled={disabled}
            onChange={(event) => edit({ ruleScript: event.currentTarget.value })}
          />
        </div>
      ) : null}
      {readOnly ? null : (
        <div data-settings-row="" className="space-y-2 py-3">
          <Button
            size="sm"
            disabled={disabled || !draft.edits || !validLimit}
            onClick={() => void save()}
          >
            {t('components.settings.repository.recycle.save', 'Save settings')}
          </Button>
          {!validLimit || draft.result === 'error' ? (
            <p role="alert" className="text-settings-detail text-destructive">
              {!validLimit
                ? t(
                    'settings.customExtensions.recycle.invalidLimit',
                    'Enter a non-negative whole number.'
                  )
                : draft.error}
            </p>
          ) : draft.result === 'saved' ? (
            <p role="status" className="text-settings-detail text-muted-foreground">
              {t('settings.customExtensions.recycle.saved', 'Project settings saved.')}
            </p>
          ) : null}
        </div>
      )}
    </>
  )
}
