import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { storedNameMatcher } from '../../../../shared/text/typed-name-normalization'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem, worktreeIdentityKey } from '../../../../shared/worktree/id'
import { worktreeMetaIdentityKey } from '../../../../shared/worktree/identity'
import {
  branchSelectorMatches,
  runtimePathsEqual,
  type ResolvedWorktree
} from '../../workspaces/catalog/runtime-worktree-path-identity'
import { parseExactWorktreeIdSelector } from '../../workspaces/catalog/runtime-worktree-selection'
import { deriveFolderWorkspaceHost } from '../../workspaces/catalog/workspace-selector-candidates'
import {
  forbiddenRemoteHostError,
  isExcludedConnectionId,
  isExcludedRemoteHostId,
  isExcludedWorkspaceId,
  isRecordRow,
  isRepoIdExcludedWithHost,
  nonEmptyText,
  repoHostKey,
  resolveBareWorktreeOwnerExclusion,
  stripIdPrefix,
  type ExcludedStoreIndex,
  type OwnWslHostLookup
} from './device-remote-host-index'

type Row = Record<string, unknown>

export type PinnedWorkspaceTarget = {
  kind: 'worktree' | 'folder'
  worktreeId: string
  selector: string
  hostId: string
}

export type PinnedRepoTarget = {
  repoId: string
  hostId: string
}

export async function assertRepoSelectorAllowed(
  selector: string,
  explicitHostId: string | undefined,
  index: ExcludedStoreIndex,
  isOwnWslHost?: OwnWslHostLookup
): Promise<PinnedRepoTarget> {
  if (explicitHostId && (await isExcludedRemoteHostId(explicitHostId, isOwnWslHost))) {
    throw forbiddenRemoteHostError()
  }
  const matched = matchReposBySelector(index.repos, selector)
  const scoped = explicitHostId
    ? matched.filter((repo) => getRepoExecutionHostId(repo) === explicitHostId)
    : matched
  if (scoped.length > 0) {
    const distinct = new Map<string, PinnedRepoTarget>()
    for (const repo of scoped) {
      const hostId = getRepoExecutionHostId(repo)
      if (await isExcludedRemoteHostId(hostId, isOwnWslHost)) {
        throw forbiddenRemoteHostError()
      }
      distinct.set(repoHostKey(hostId, repo.id), { repoId: repo.id, hostId })
    }
    if (distinct.size === 1) {
      return [...distinct.values()][0]!
    }
    throw forbiddenRemoteHostError()
  }
  const stripped = stripIdPrefix(selector)
  if (
    explicitHostId &&
    index.localRepoHostKeys.has(repoHostKey(explicitHostId, stripped)) &&
    !index.excludedRepoHostKeys.has(repoHostKey(explicitHostId, stripped))
  ) {
    return { repoId: stripped, hostId: explicitHostId }
  }
  if (!explicitHostId && index.localRepoIds.has(stripped) && !index.excludedRepoIds.has(stripped)) {
    return { repoId: stripped, hostId: LOCAL_EXECUTION_HOST_ID }
  }
  throw forbiddenRemoteHostError()
}

export function matchReposBySelector(repos: readonly Repo[], selector: string): Repo[] {
  if (selector.startsWith('id:')) {
    return repos.filter((repo) => repo.id === selector.slice(3))
  }
  if (selector.startsWith('path:')) {
    const target = selector.slice(5)
    return repos.filter(
      (repo) => typeof repo.path === 'string' && runtimePathsEqual(repo.path, target)
    )
  }
  const matchesName = storedNameMatcher(selector.startsWith('name:') ? selector.slice(5) : selector)
  if (selector.startsWith('name:')) {
    return repos.filter(
      (repo) => typeof repo.displayName === 'string' && matchesName(repo.displayName)
    )
  }
  return repos.filter(
    (repo) =>
      repo.id === selector ||
      (typeof repo.path === 'string' && runtimePathsEqual(repo.path, selector)) ||
      (typeof repo.displayName === 'string' && matchesName(repo.displayName))
  )
}

export function matchResolvedWorktrees(
  selector: string,
  worktrees: readonly ResolvedWorktree[]
): ResolvedWorktree[] {
  if (selector.startsWith('identity:')) {
    const key = selector.slice(9)
    return worktrees.filter(
      (wt) => (wt.identity?.key ?? worktreeMetaIdentityKey(wt.id, wt)) === key
    )
  }
  if (selector.startsWith('id:')) {
    const id = selector.slice(3)
    const exact = worktrees.filter((wt) => wt.id === id)
    return exact.length > 0
      ? exact
      : worktrees.filter((wt) => worktreeIdentityKey(wt.id) === worktreeIdentityKey(id))
  }
  if (selector.startsWith('path:')) {
    const target = selector.slice(5)
    return worktrees.filter(
      (wt) => typeof wt.path === 'string' && runtimePathsEqual(wt.path, target)
    )
  }
  if (selector.startsWith('branch:')) {
    return worktrees.filter((wt) => branchSelectorMatches(wt.branch, selector.slice(7)))
  }
  if (selector.startsWith('name:')) {
    const matchesName = storedNameMatcher(selector.slice(5))
    return worktrees.filter(
      (wt) => typeof wt.displayName === 'string' && matchesName(wt.displayName)
    )
  }
  if (selector.startsWith('issue:')) {
    const target = selector.slice(6)
    return worktrees.filter((wt) => wt.linkedIssue !== null && String(wt.linkedIssue) === target)
  }
  return worktrees.filter(
    (wt) =>
      wt.id === selector ||
      (typeof wt.path === 'string' && runtimePathsEqual(wt.path, selector)) ||
      branchSelectorMatches(wt.branch, selector)
  )
}

export async function resolveAllowedFolders(
  folderRows: readonly ExcludedStoreIndex['folderCatalog']['folderWorkspaces'][number][],
  explicitHostId: string | undefined,
  index: ExcludedStoreIndex,
  isOwnWslHost?: OwnWslHostLookup
): Promise<PinnedWorkspaceTarget[]> {
  const resolved: PinnedWorkspaceTarget[] = []
  for (const folder of folderRows) {
    const derived = deriveFolderWorkspaceHost(index.folderCatalog, folder)
    const raw: Row = isRecordRow(folder) ? folder : {}
    const hostId = derived?.hostId ?? nonEmptyText(raw.executionHostId) ?? nonEmptyText(raw.hostId)
    const connId = derived?.connectionId ?? nonEmptyText(raw.connectionId)
    if (explicitHostId && hostId && hostId !== explicitHostId) {
      continue
    }
    if (
      (!hostId && !derived && !explicitHostId) ||
      (hostId && (await isExcludedRemoteHostId(hostId, isOwnWslHost))) ||
      isExcludedConnectionId(connId)
    ) {
      throw forbiddenRemoteHostError()
    }
    const key = folderWorkspaceKey(folder.id)
    resolved.push({
      kind: 'folder',
      worktreeId: key,
      selector: key,
      hostId: hostId ?? explicitHostId ?? LOCAL_EXECUTION_HOST_ID
    })
  }
  return resolved
}

export async function assertWorktreeMetaMatchesAllowed(
  selector: string,
  effectiveHostId: string | undefined,
  index: ExcludedStoreIndex,
  isOwnWslHost?: OwnWslHostLookup
): Promise<void> {
  const hasPrefix = selector.includes(':')
  const nameMatcher = selector.startsWith('name:')
    ? storedNameMatcher(selector.slice(5))
    : !hasPrefix
      ? storedNameMatcher(selector)
      : null
  const pathTarget = selector.startsWith('path:') ? selector.slice(5) : !hasPrefix ? selector : null
  const identityTarget = selector.startsWith('identity:') ? selector.slice(9) : null
  const issueTarget = selector.startsWith('issue:') ? selector.slice(6) : null
  const exactId = parseExactWorktreeIdSelector(selector)?.id ?? stripIdPrefix(selector)
  const exactKey = worktreeIdentityKey(exactId)

  for (const [id, meta] of index.worktreeMetaById) {
    const wtPath = splitWorktreeIdForFilesystem(id)?.worktreePath
    const matched =
      id === exactId ||
      worktreeIdentityKey(id) === exactKey ||
      (identityTarget !== null && worktreeMetaIdentityKey(id, meta) === identityTarget) ||
      (pathTarget !== null && wtPath !== undefined && runtimePathsEqual(wtPath, pathTarget)) ||
      (nameMatcher !== null &&
        typeof meta.displayName === 'string' &&
        nameMatcher(meta.displayName)) ||
      (issueTarget !== null && meta.linkedIssue != null && String(meta.linkedIssue) === issueTarget)
    const metaHost = meta.hostId
    if (!matched || (effectiveHostId && metaHost && metaHost !== effectiveHostId)) {
      continue
    }
    if (
      (metaHost && (await isExcludedRemoteHostId(metaHost, isOwnWslHost))) ||
      (await isExcludedWorkspaceId(id, index, isOwnWslHost, { explicitHostId: effectiveHostId }))
    ) {
      throw forbiddenRemoteHostError()
    }
  }
}

/** Exact worktreeMeta proof for pruned/unscanned worktrees; fabricated paths with no record return null. */
export async function findExactAllowedWorktreeMeta(
  exactId: string,
  repoId: string,
  effectiveHostId: string | undefined,
  index: ExcludedStoreIndex,
  isOwnWslHost?: OwnWslHostLookup
): Promise<PinnedWorkspaceTarget | null> {
  const exactKey = worktreeIdentityKey(exactId)
  const matches: PinnedWorkspaceTarget[] = []
  for (const [id, meta] of index.worktreeMetaById) {
    if (id !== exactId && worktreeIdentityKey(id) !== exactKey) {
      continue
    }
    const metaHost = meta.hostId
    if (effectiveHostId && metaHost && metaHost !== effectiveHostId) {
      continue
    }
    if (metaHost) {
      if (
        (await isExcludedRemoteHostId(metaHost, isOwnWslHost)) ||
        isRepoIdExcludedWithHost(repoId, metaHost, index) ||
        !index.localRepoHostKeys.has(repoHostKey(metaHost, repoId))
      ) {
        throw forbiddenRemoteHostError()
      }
      matches.push({ kind: 'worktree', worktreeId: id, selector: `id:${id}`, hostId: metaHost })
      continue
    }
    if (resolveBareWorktreeOwnerExclusion(id, index) !== 'local') {
      throw forbiddenRemoteHostError()
    }
    const resolvedHost = effectiveHostId ?? LOCAL_EXECUTION_HOST_ID
    if (
      (await isExcludedRemoteHostId(resolvedHost, isOwnWslHost)) ||
      !index.localRepoHostKeys.has(repoHostKey(resolvedHost, repoId))
    ) {
      throw forbiddenRemoteHostError()
    }
    matches.push({ kind: 'worktree', worktreeId: id, selector: `id:${id}`, hostId: resolvedHost })
  }
  return matches.length === 1 ? matches[0]! : null
}
