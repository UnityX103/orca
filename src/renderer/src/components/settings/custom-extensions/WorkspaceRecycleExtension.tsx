import { useState } from 'react'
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
import type { WorktreeRecycleHostStatus } from '../../../../../shared/worktree/recycle/worktree-recycle-types'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { getRepositoryRecycleHost } from '../repository/worktrees/repository-recycle-settings'
import { RepositoryRecycleControls } from '../repository/worktrees/RepositoryRecycleSection'
import type { RecycleDraft } from '../repository/worktrees/RepositoryRecycleEditor'
import { WorkspaceRecycleHostControl } from './WorkspaceRecycleHostControl'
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
  const [hostStatus, setHostStatus] = useState<WorktreeRecycleHostStatus | null>()
  const [drafts, setDrafts] = useState<Record<string, RecycleDraft>>({})
  const projects = repos.filter((repo) => !isFolderRepo(repo))
  const activeKey = active
    ? getRepoHostIdentityForParts(active.repoId, active.hostId ?? LOCAL_EXECUTION_HOST_ID)
    : undefined
  const projectKey = (repo: Repo) => encodeURIComponent(getRepoHostIdentity(repo))
  const repo =
    projects.find((row) => projectKey(row) === picked) ??
    projects.find((row) => getRepoHostIdentity(row) === activeKey) ??
    projects.find((row) => getRepositoryRecycleHost(row)) ??
    projects[0]
  const host = repo ? getRepositoryRecycleHost(repo) : null
  const webClient = isWebClientLocation()
  const key = repo ? projectKey(repo) : undefined

  return (
    <SettingsGroup id={entry.targetSectionId} title={entry.title} description={entry.description}>
      <WorkspaceRecycleHostControl status={hostStatus} onStatus={setHostStatus} />
      {!repo ? (
        <p data-settings-row="" className="py-3 text-settings-detail text-muted-foreground">
          {t(
            'settings.customExtensions.recycle.noProjects',
            'Add a Git project to configure workspace recycling.'
          )}
        </p>
      ) : null}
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
                {projects.map((row) => {
                  const rowHostId = getRepoExecutionHostId(row)
                  const rowHost = parseRoutableExecutionHostId(rowHostId)
                  const hostName =
                    rowHost?.kind === 'runtime'
                      ? (environments.find(({ id }) => id === rowHost.environmentId)?.name ??
                        rowHost.environmentId)
                      : webClient
                        ? t('settings.customExtensions.recycle.connectedHost', 'Connected host')
                        : row.connectionId
                          ? `${t('settings.customExtensions.recycle.sshHost', 'SSH')} (${row.connectionId})`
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
      {repo && host && key ? (
        <RepositoryRecycleControls
          key={key}
          repo={repo}
          host={host}
          draft={drafts[key] ?? {}}
          setDraft={(draft) => setDrafts((current) => ({ ...current, [key]: draft }))}
          hostRevision={host.kind === 'local' && !webClient ? hostStatus?.gate : undefined}
        />
      ) : repo ? (
        <p
          data-settings-row=""
          role="status"
          className="py-3 text-settings-detail text-muted-foreground"
        >
          {t(
            'settings.customExtensions.recycle.unroutable',
            'This project is read-only here. Recycling requires a native Windows or macOS Git checkout on its execution host.'
          )}
        </p>
      ) : null}
    </SettingsGroup>
  )
}
