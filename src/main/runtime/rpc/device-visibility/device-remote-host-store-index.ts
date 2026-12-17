import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isWslHookRelayConnectionId } from '../../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  deriveFolderWorkspaceHost,
  folderCatalogOf
} from '../../workspaces/catalog/workspace-selector-candidates'
import type { DeviceVisibilityRuntime } from './device-visibility-scope'
import {
  emptyExcludedStoreIndex,
  isExcludedConnectionId,
  isOwnWslEnvironment,
  isRecordRow,
  isRepoIdExcludedWithHost,
  nonEmptyText,
  repoHostKey,
  type ExcludedStoreIndex,
  type OwnWslHostLookup
} from './device-remote-host-index'

type Row = Record<string, unknown>

function initStoreIndexFromStore(store: RuntimeStore | null): ExcludedStoreIndex {
  const index = emptyExcludedStoreIndex()
  if (!store) {
    return index
  }
  index.repos = store.getRepos?.() ?? []
  index.folderCatalog = folderCatalogOf(store)
  const metaMap = new Map<string, WorktreeMeta>()
  for (const [id, meta] of Object.entries(store.getAllWorktreeMeta?.() ?? {})) {
    if (meta) {
      metaMap.set(id, meta)
    }
  }
  index.worktreeMetaById = metaMap
  return index
}

export function buildSyncExcludedStoreIndex(
  store: RuntimeStore | null,
  isExcludedHost: (hostId: string | null | undefined) => boolean,
  ownWslEnvironmentIds?: ReadonlySet<string>
): ExcludedStoreIndex {
  const index = initStoreIndexFromStore(store)
  if (ownWslEnvironmentIds) {
    for (const id of ownWslEnvironmentIds) {
      index.ownWslEnvironmentIds.add(id)
    }
  }
  if (!store) {
    return index
  }
  for (const repo of index.repos) {
    const hostId = getRepoExecutionHostId(repo)
    if (isExcludedHost(hostId)) {
      index.excludedRepoIds.add(repo.id)
      index.excludedRepoHostKeys.add(repoHostKey(hostId, repo.id))
    } else {
      index.localRepoIds.add(repo.id)
      index.localRepoHostKeys.add(repoHostKey(hostId, repo.id))
    }
  }
  for (const folder of store.getFolderWorkspaces?.() ?? []) {
    const raw: Row = isRecordRow(folder) ? folder : {}
    const derived = deriveFolderWorkspaceHost(index.folderCatalog, folder)
    const hostId = derived?.hostId ?? nonEmptyText(raw.executionHostId) ?? nonEmptyText(raw.hostId)
    const connId = derived?.connectionId ?? nonEmptyText(raw.connectionId)
    const excluded = isExcludedHost(hostId) || isExcludedConnectionId(connId)
    const key = folderWorkspaceKey(folder.id)
    const target = excluded ? index.excludedWorkspaceKeys : index.localWorkspaceKeys
    target.add(folder.id)
    target.add(key)
    if (hostId) {
      target.add(`${hostId}|${key}`)
    }
  }
  const projectLocalSetups = new Set<string>()
  const projectAnySetups = new Set<string>()
  for (const setup of store.getProjectHostSetups?.() ?? []) {
    projectAnySetups.add(setup.projectId)
    const setupHost = setup.executionHostId ?? setup.hostId
    const excluded =
      isExcludedHost(setup.hostId) ||
      isExcludedHost(setup.executionHostId) ||
      isExcludedConnectionId(setup.connectionId) ||
      (setup.repoId ? isRepoIdExcludedWithHost(setup.repoId, setupHost, index) : false) ||
      (setup.runtimeOwnerEnvironmentId
        ? isExcludedHost(`runtime:${encodeURIComponent(setup.runtimeOwnerEnvironmentId)}`)
        : false)
    if (excluded) {
      index.excludedSetupIds.add(setup.id)
    } else {
      projectLocalSetups.add(setup.projectId)
    }
  }
  for (const project of store.getProjects?.() ?? []) {
    const hasLocalSetup = projectLocalSetups.has(project.id)
    const hasLocalSource = project.sourceRepoIds.some(
      (id) => !isRepoIdExcludedWithHost(id, undefined, index)
    )
    const hasAnyBinding = projectAnySetups.has(project.id) || project.sourceRepoIds.length > 0
    if (hasAnyBinding && !hasLocalSetup && !hasLocalSource && !project.isStandalone) {
      index.excludedProjectIds.add(project.id)
    }
  }
  return index
}

export async function collectExcludedStoreIndex(
  runtime: Pick<DeviceVisibilityRuntime, 'requireStore'>,
  isOwnWslHost?: OwnWslHostLookup
): Promise<ExcludedStoreIndex> {
  let store: RuntimeStore | null = null
  try {
    store = runtime.requireStore?.() ?? null
  } catch {
    return emptyExcludedStoreIndex()
  }
  if (!store) {
    return emptyExcludedStoreIndex()
  }
  const envIds = new Set<string>()
  const addEnv = (hostId: string | null | undefined) => {
    const parsed = hostId ? parseExecutionHostId(hostId) : null
    if (parsed?.kind === 'runtime') {
      envIds.add(parsed.environmentId)
    }
  }
  for (const repo of store.getRepos?.() ?? []) {
    addEnv(getRepoExecutionHostId(repo))
  }
  for (const folder of store.getFolderWorkspaces?.() ?? []) {
    const raw: Row = isRecordRow(folder) ? folder : {}
    addEnv(nonEmptyText(raw.executionHostId) ?? nonEmptyText(raw.hostId))
  }
  for (const setup of store.getProjectHostSetups?.() ?? []) {
    addEnv(setup.hostId)
    addEnv(setup.executionHostId)
    if (setup.runtimeOwnerEnvironmentId) {
      envIds.add(setup.runtimeOwnerEnvironmentId)
    }
  }
  const ownWsl = new Set<string>()
  await Promise.all(
    [...envIds].map(async (envId) => {
      if (await isOwnWslEnvironment(envId, isOwnWslHost)) {
        ownWsl.add(envId)
      }
    })
  )
  return buildSyncExcludedStoreIndex(
    store,
    (hostId) => {
      if (!hostId || hostId === LOCAL_EXECUTION_HOST_ID || hostId === 'all') {
        return false
      }
      if (isWslHookRelayConnectionId(hostId)) {
        return false
      }
      const parsed = parseExecutionHostId(hostId)
      if (!parsed || parsed.kind === 'local') {
        return false
      }
      return parsed.kind === 'ssh' ? true : !ownWsl.has(parsed.environmentId)
    },
    ownWsl
  )
}
