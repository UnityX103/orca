import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  isLocalHookConnectionId,
  isWslHookRelayConnectionId
} from '../../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { workspaceKeyOfRow } from '../../../../shared/workspace/identity/workspace-scope'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'
import type { FolderCatalog } from '../../workspaces/catalog/workspace-selector-candidates'
import { runtimePathsEqual } from '../../workspaces/catalog/runtime-worktree-path-identity'

export {
  buildSyncExcludedStoreIndex,
  collectExcludedStoreIndex
} from './device-remote-host-store-index'

export type OwnWslHostLookup = (environmentId: string) => Promise<boolean>

export type ExcludedStoreIndex = {
  excludedRepoIds: Set<string>
  localRepoIds: Set<string>
  excludedRepoHostKeys: Set<string>
  localRepoHostKeys: Set<string>
  excludedWorkspaceKeys: Set<string>
  localWorkspaceKeys: Set<string>
  excludedSetupIds: Set<string>
  excludedProjectIds: Set<string>
  ownWslEnvironmentIds: Set<string>
  repos: readonly Repo[]
  folderCatalog: FolderCatalog
  worktreeMetaById: ReadonlyMap<string, WorktreeMeta>
}

type Row = Record<string, unknown>

export const isRecordRow = (value: unknown): value is Row =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const nonEmptyText = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined

export const stripIdPrefix = (value: string): string =>
  value.startsWith('id:') ? value.slice(3) : value

export function emptyExcludedStoreIndex(): ExcludedStoreIndex {
  return {
    excludedRepoIds: new Set(),
    localRepoIds: new Set(),
    excludedRepoHostKeys: new Set(),
    localRepoHostKeys: new Set(),
    excludedWorkspaceKeys: new Set(),
    localWorkspaceKeys: new Set(),
    excludedSetupIds: new Set(),
    excludedProjectIds: new Set(),
    ownWslEnvironmentIds: new Set(),
    repos: [],
    folderCatalog: { folderWorkspaces: [], projectGroups: [], repos: [] },
    worktreeMetaById: new Map()
  }
}

export function isExcludedConnectionId(connectionId: string | null | undefined): boolean {
  return Boolean(connectionId) && !isLocalHookConnectionId(connectionId)
}

export async function isOwnWslEnvironment(
  environmentId: string,
  isOwnWslHost?: OwnWslHostLookup
): Promise<boolean> {
  return await (isOwnWslHost?.(environmentId).catch(() => false) ?? Promise.resolve(false))
}

export async function isExcludedRemoteHostId(
  hostId: string | null | undefined,
  isOwnWslHost?: OwnWslHostLookup
): Promise<boolean> {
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
  if (parsed.kind === 'ssh') {
    return true
  }
  return !(await isOwnWslEnvironment(parsed.environmentId, isOwnWslHost))
}

export function repoIdFromWorktreeId(worktreeId: string): string | undefined {
  const unprefixed = stripIdPrefix(worktreeId)
  const bare = isWorktreeHostIdentity(unprefixed)
    ? getWorktreeIdFromHostIdentity(unprefixed)
    : unprefixed
  const sep = bare.indexOf('::')
  return sep > 0 ? bare.slice(0, sep) : undefined
}

export function worktreePathFromWorktreeId(worktreeId: string): string | undefined {
  const unprefixed = stripIdPrefix(worktreeId)
  const bare = isWorktreeHostIdentity(unprefixed)
    ? getWorktreeIdFromHostIdentity(unprefixed)
    : unprefixed
  const sep = bare.indexOf('::')
  return sep > 0 && sep + 2 < bare.length ? bare.slice(sep + 2) : undefined
}

export function repoHostKey(hostId: string, repoId: string): string {
  return `${hostId}|${repoId}`
}

export function splitHostQualifiedRepoKey(key: string): {
  hostId: string | null
  repoId: string
} {
  const sep = key.indexOf('|')
  return sep > 0
    ? { hostId: key.slice(0, sep), repoId: key.slice(sep + 1) }
    : { hostId: null, repoId: key }
}

/** Resolves whether a repoId is excluded given an optional hostId; avoids dropping local copies of same-ID cross-host repos. */
export function isRepoIdExcludedWithHost(
  repoId: string,
  hostId: string | null | undefined,
  index: ExcludedStoreIndex
): boolean {
  if (hostId) {
    if (index.excludedRepoHostKeys.has(repoHostKey(hostId, repoId))) {
      return true
    }
    if (index.localRepoHostKeys.has(repoHostKey(hostId, repoId))) {
      return false
    }
  }
  return index.excludedRepoIds.has(repoId) && !index.localRepoIds.has(repoId)
}

export function resolveBareWorktreeOwnerExclusion(
  bareWorktreeId: string,
  index: ExcludedStoreIndex
): 'excluded' | 'local' | 'ambiguous' | 'unknown' {
  const repoId = repoIdFromWorktreeId(bareWorktreeId)
  if (!repoId) {
    return 'unknown'
  }
  const hasExcluded = index.excludedRepoIds.has(repoId)
  const hasLocal = index.localRepoIds.has(repoId)
  if (hasExcluded !== hasLocal) {
    return hasExcluded ? 'excluded' : 'local'
  }
  if (!hasExcluded) {
    return 'unknown'
  }
  // Same repoId exists on both local and excluded host(s): disambiguate by metadata host or path.
  const meta = index.worktreeMetaById.get(bareWorktreeId)
  const metaHost = meta?.hostId
  if (metaHost) {
    if (index.excludedRepoHostKeys.has(repoHostKey(metaHost, repoId))) {
      return 'excluded'
    }
    if (index.localRepoHostKeys.has(repoHostKey(metaHost, repoId))) {
      return 'local'
    }
  }
  const wtPath = worktreePathFromWorktreeId(bareWorktreeId)
  if (wtPath) {
    const matched = index.repos.filter(
      (repo) =>
        repo.id === repoId &&
        (runtimePathsEqual(repo.path, wtPath) || wtPath.startsWith(`${repo.path}/`))
    )
    if (matched.length > 0) {
      const anyExcluded = matched.some((r) =>
        index.excludedRepoHostKeys.has(repoHostKey(getRepoExecutionHostId(r), r.id))
      )
      const anyLocal = matched.some((r) =>
        index.localRepoHostKeys.has(repoHostKey(getRepoExecutionHostId(r), r.id))
      )
      if (anyExcluded !== anyLocal) {
        return anyExcluded ? 'excluded' : 'local'
      }
    }
  }
  return 'ambiguous'
}

export async function isExcludedWorkspaceId(
  workspaceId: string | null | undefined,
  index: ExcludedStoreIndex,
  isOwnWslHost?: OwnWslHostLookup,
  options?: { failClosedOnAmbiguous?: boolean; explicitHostId?: string }
): Promise<boolean> {
  if (!workspaceId) {
    return false
  }
  if (
    options?.explicitHostId &&
    (await isExcludedRemoteHostId(options.explicitHostId, isOwnWslHost))
  ) {
    return true
  }
  const unprefixed = stripIdPrefix(workspaceId)
  const qualifiedHost = getExecutionHostIdFromWorktreeHostIdentity(unprefixed)
  if (qualifiedHost) {
    return (
      (await isExcludedRemoteHostId(qualifiedHost, isOwnWslHost)) ||
      index.excludedWorkspaceKeys.has(unprefixed)
    )
  }
  if (options?.explicitHostId) {
    const repoId = repoIdFromWorktreeId(unprefixed)
    if (repoId) {
      return isRepoIdExcludedWithHost(repoId, options.explicitHostId, index)
    }
  }
  if (
    index.excludedWorkspaceKeys.has(unprefixed) ||
    index.excludedWorkspaceKeys.has(workspaceKeyOfRow(unprefixed))
  ) {
    return true
  }
  const owner = resolveBareWorktreeOwnerExclusion(unprefixed, index)
  return owner === 'excluded' || (owner === 'ambiguous' && options?.failClosedOnAmbiguous !== false)
}

export function isProvenLocalWorkspace(
  workspaceId: string | undefined,
  index: ExcludedStoreIndex
): boolean {
  if (!workspaceId) {
    return false
  }
  const unprefixed = stripIdPrefix(workspaceId)
  const qualifiedHost = getExecutionHostIdFromWorktreeHostIdentity(unprefixed)
  const bare = isWorktreeHostIdentity(unprefixed)
    ? getWorktreeIdFromHostIdentity(unprefixed)
    : unprefixed
  if (
    index.localWorkspaceKeys.has(unprefixed) ||
    index.localWorkspaceKeys.has(bare) ||
    index.localWorkspaceKeys.has(workspaceKeyOfRow(bare))
  ) {
    return true
  }
  if (qualifiedHost) {
    const repoId = repoIdFromWorktreeId(bare)
    return !!repoId && index.localRepoHostKeys.has(repoHostKey(qualifiedHost, repoId))
  }
  return resolveBareWorktreeOwnerExclusion(bare, index) === 'local'
}

export function forbiddenRemoteHostError(
  message = 'Remote hosts are excluded for this device.'
): Error {
  return Object.assign(new Error(message), { code: 'forbidden' })
}
