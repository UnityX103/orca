import { useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import { useActiveWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate } from '@/i18n/use-translate'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts
} from '../../../../../shared/repository/repo-host-identity'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { WorktreeRecycleAvailability } from '../../../../../shared/worktree/recycle/worktree-recycle-types'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsNavigationRow } from '../form-controls/SettingsNavigationRow'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { RecycleHostInstructions } from '../repository/worktrees/RecycleHostInstructions'
import {
  getRepositoryRecycleHost,
  getRepositoryRecycleSearchEntry,
  type RepositoryRecycleHost
} from '../repository/worktrees/repository-recycle-settings'
import { projectWorktreeRecycleActions } from '../repository/worktrees/project-worktree-recycle-actions'
import type { SettingsSearchEntry } from '../search/settings-search'

export function WorkspaceRecycleExtension({
  repos,
  entry
}: {
  repos: readonly Repo[]
  entry: SettingsSearchEntry
}): React.JSX.Element {
  const t = useTranslate()
  const active = useActiveWorktree()
  const environments = useAppStore((state) => state.runtimeEnvironments)
  const [picked, setPicked] = useState('')
  const activeKey = active
    ? getRepoHostIdentityForParts(active.repoId, active.hostId ?? LOCAL_EXECUTION_HOST_ID)
    : undefined
  const projectKey = (repo: Repo) => encodeURIComponent(getRepoHostIdentity(repo))
  const repo =
    repos.find((row) => projectKey(row) === picked) ??
    repos.find((row) => getRepoHostIdentity(row) === activeKey) ??
    repos.find((row) => getRepositoryRecycleHost(row)) ??
    repos[0]
  const host = repo ? getRepositoryRecycleHost(repo) : null
  const webClient = isWebClientLocation()

  return (
    <SettingsGroup id={entry.targetSectionId} title={entry.title} description={entry.description}>
      <div data-settings-row="" className="space-y-2 py-3 text-settings-detail">
        <RecycleHostInstructions />
        {!repo ? (
          <p>
            {t(
              'settings.customExtensions.recycle.noProjects',
              'Add a Git project to check its recycling settings.'
            )}
          </p>
        ) : null}
      </div>
      {repo ? (
        <SettingsRow
          htmlFor="custom-extensions-recycle-project"
          label={t('settings.customExtensions.recycle.project', 'Project checkout')}
          control={
            <Select value={projectKey(repo)} onValueChange={setPicked}>
              <SelectTrigger
                id="custom-extensions-recycle-project"
                size="sm"
                className="max-w-full sm:max-w-80"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="max-w-[min(28rem,90vw)]">
                {repos.map((row) => {
                  const rowHostId = getRepoExecutionHostId(row)
                  const rowHost = parseRoutableExecutionHostId(rowHostId)
                  const hostName =
                    rowHost?.kind === 'runtime'
                      ? (environments.find(({ id }) => id === rowHost.environmentId)?.name ??
                        rowHost.environmentId)
                      : webClient
                        ? t('settings.customExtensions.recycle.connectedHost', 'Connected host')
                        : row.connectionId
                          ? t('settings.customExtensions.recycle.sshHost', 'SSH')
                          : rowHostId === LOCAL_EXECUTION_HOST_ID
                            ? t('settings.customExtensions.recycle.thisComputer', 'This computer')
                            : rowHostId
                  return (
                    <SelectItem key={projectKey(row)} value={projectKey(row)}>
                      {row.displayName} · {hostName} · {row.path}
                    </SelectItem>
                  )
                })}
              </SelectContent>
            </Select>
          }
        />
      ) : null}
      {repo && host ? (
        <RecycleAvailabilityRows key={projectKey(repo)} repo={repo} host={host} />
      ) : repo ? (
        <p data-settings-row="" role="status" className="py-3 text-settings-detail">
          {isFolderRepo(repo)
            ? t(
                'settings.customExtensions.recycle.folder',
                'Workspace recycling requires a Git project. This is a folder project.'
              )
            : t(
                'settings.customExtensions.recycle.unroutable',
                'Workspace recycling is unavailable for this project’s execution host.'
              )}
        </p>
      ) : null}
    </SettingsGroup>
  )
}

function RecycleAvailabilityRows({ repo, host }: { repo: Repo; host: RepositoryRecycleHost }) {
  const t = useTranslate()
  const environmentId = host.kind === 'runtime' ? host.environmentId : undefined
  const [status, setStatus] = useState<WorktreeRecycleAvailability | null>()
  const { id: repoId, worktreeRecycle } = repo
  useEffect(() => {
    let current = true
    void projectWorktreeRecycleActions(repoId, environmentId)
      .readAvailability()
      .then(
        (result) => {
          if (current) {
            setStatus(result)
          }
        },
        () => {
          if (current) {
            setStatus(null)
          }
        }
      )
    return () => {
      current = false
    }
  }, [repoId, environmentId, worktreeRecycle?.enabled, worktreeRecycle?.idleLimit])

  const enabled = t('settings.customExtensions.recycle.enabled', 'Enabled')
  const disabled = t('settings.customExtensions.recycle.disabled', 'Off')
  const unknown =
    status === undefined
      ? t('settings.customExtensions.recycle.checking', 'Checking status…')
      : t('settings.customExtensions.recycle.unknown', 'Status unavailable')
  const hostStatus =
    status?.hostGate === 'enabled'
      ? enabled
      : status?.hostGate === 'disabled'
        ? disabled
        : status?.hostGate === 'unsupported'
          ? t('settings.customExtensions.recycle.unsupported', 'Unsupported for this checkout')
          : unknown
  const projectStatus = !status
    ? unknown
    : !status.projectEnabled
      ? disabled
      : status.idleLimit === 0
        ? t('settings.customExtensions.recycle.paused', 'Enabled, paused by idle limit (0)')
        : enabled
  const statusValue = (value: string) => (
    <span role="status" className="text-settings-detail text-muted-foreground">
      {value}
    </span>
  )

  return (
    <>
      <SettingsRow
        label={t('settings.customExtensions.recycle.hostGate', 'Execution host experiment')}
        control={statusValue(hostStatus)}
      />
      <SettingsRow
        label={t('components.settings.repository.recycle.enabled', 'Reuse idle worktrees')}
        control={statusValue(projectStatus)}
      />
      <SettingsNavigationRow
        title={t(
          'settings.customExtensions.recycle.openProject',
          'Open project recycling settings'
        )}
        description={
          environmentId || isWebClientLocation()
            ? t(
                'settings.customExtensions.recycle.readOnly',
                'To change these project settings, open Orca on the execution host.'
              )
            : t(
                'settings.customExtensions.recycle.projectSettings',
                'Set the idle limit, eviction order, and recycle rule.'
              )
        }
        onClick={() => {
          const { setSettingsSearchQuery, openSettingsTarget } = useAppStore.getState()
          setSettingsSearchQuery('')
          openSettingsTarget({
            pane: 'repo',
            repoId,
            hostId: host.id,
            sectionId: getRepositoryRecycleSearchEntry(t).targetSectionId
          })
        }}
      />
    </>
  )
}
