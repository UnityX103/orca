import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { folderIdOfSelector } from '../../../../shared/workspace/identity/workspace-scope'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'
import {
  runtimePathsEqual,
  type ResolvedWorktree
} from '../../workspaces/catalog/runtime-worktree-path-identity'
import { parseExactWorktreeIdSelector } from '../../workspaces/catalog/runtime-worktree-selection'
import { matchFolderWorkspaceRows } from '../../workspaces/catalog/workspace-selector-candidates'
import type { RemoteHostAdmissionRuntime } from './device-remote-host-admission'
import {
  forbiddenRemoteHostError,
  isExcludedRemoteHostId,
  isExcludedWorkspaceId,
  isProvenLocalWorkspace,
  isRecordRow,
  isRepoIdExcludedWithHost,
  nonEmptyText,
  stripIdPrefix,
  type ExcludedStoreIndex,
  type OwnWslHostLookup
} from './device-remote-host-index'
import {
  assertRepoSelectorAllowed,
  assertWorktreeMetaMatchesAllowed,
  findExactAllowedWorktreeMeta,
  matchResolvedWorktrees,
  resolveAllowedFolders,
  type PinnedWorkspaceTarget
} from './device-remote-host-selector-match'

export {
  assertRepoSelectorAllowed,
  type PinnedRepoTarget,
  type PinnedWorkspaceTarget
} from './device-remote-host-selector-match'

type Row = Record<string, unknown>

async function loadAuthoritativeWorktrees(
  runtime: RemoteHostAdmissionRuntime
): Promise<{ worktrees: readonly ResolvedWorktree[]; authoritative: boolean }> {
  if (runtime.listResolvedWorktreesForAdmission) {
    try {
      return { worktrees: await runtime.listResolvedWorktreesForAdmission(), authoritative: true }
    } catch {
      return { worktrees: [], authoritative: false }
    }
  }
  const cached = runtime.workspaceRows?.resolvedWorktrees?.()
  return Array.isArray(cached)
    ? { worktrees: cached, authoritative: true }
    : { worktrees: [], authoritative: false }
}

export async function assertWorkspaceSelectorAllowed(
  selector: string,
  explicitHostId: string | undefined,
  runtime: RemoteHostAdmissionRuntime,
  index: ExcludedStoreIndex,
  isOwnWslHost?: OwnWslHostLookup
): Promise<PinnedWorkspaceTarget> {
  const unprefixed = stripIdPrefix(selector)
  const qualifiedHost = getExecutionHostIdFromWorktreeHostIdentity(unprefixed)
  if (
    (explicitHostId && (await isExcludedRemoteHostId(explicitHostId, isOwnWslHost))) ||
    (qualifiedHost && (await isExcludedRemoteHostId(qualifiedHost, isOwnWslHost)))
  ) {
    throw forbiddenRemoteHostError()
  }
  const effectiveHostId = qualifiedHost ?? explicitHostId
  const inner = isWorktreeHostIdentity(unprefixed)
    ? getWorktreeIdFromHostIdentity(unprefixed)
    : selector
  const wsOpts = { explicitHostId: effectiveHostId, failClosedOnAmbiguous: true }

  const folderId = folderIdOfSelector(inner)
  if (folderId !== undefined) {
    const folders = index.folderCatalog.folderWorkspaces.filter((f) => f.id === folderId)
    if (folders.length > 1 && !effectiveHostId) {
      throw forbiddenRemoteHostError()
    }
    const pinnedFolders = await resolveAllowedFolders(folders, effectiveHostId, index, isOwnWslHost)
    if (await isExcludedWorkspaceId(inner, index, isOwnWslHost, wsOpts)) {
      throw forbiddenRemoteHostError()
    }
    if (pinnedFolders.length === 1) {
      return pinnedFolders[0]!
    }
    throw forbiddenRemoteHostError()
  }

  const matchedFolders = await resolveAllowedFolders(
    matchFolderWorkspaceRows(inner, index.folderCatalog.folderWorkspaces),
    effectiveHostId,
    index,
    isOwnWslHost
  )
  const exact = parseExactWorktreeIdSelector(inner)
  const candidateId = exact?.id ?? inner
  if (await isExcludedWorkspaceId(candidateId, index, isOwnWslHost, wsOpts)) {
    throw forbiddenRemoteHostError()
  }
  if (inner.startsWith('path:')) {
    const targetPath = inner.slice(5)
    for (const repo of index.repos) {
      const repoHost = getRepoExecutionHostId(repo)
      if (
        (!effectiveHostId || repoHost === effectiveHostId) &&
        typeof repo.path === 'string' &&
        (runtimePathsEqual(repo.path, targetPath) || targetPath.startsWith(`${repo.path}/`)) &&
        (await isExcludedRemoteHostId(repoHost, isOwnWslHost))
      ) {
        throw forbiddenRemoteHostError()
      }
    }
  }
  await assertWorktreeMetaMatchesAllowed(inner, effectiveHostId, index, isOwnWslHost)

  const { worktrees, authoritative } = await loadAuthoritativeWorktrees(runtime)
  const pinnedWorktrees = new Map<string, PinnedWorkspaceTarget>()
  if (authoritative) {
    for (const wt of matchResolvedWorktrees(inner, worktrees)) {
      if (effectiveHostId && wt.hostId !== effectiveHostId) {
        continue
      }
      const host = wt.hostId ?? effectiveHostId
      const unknownOwner = !host && !isProvenLocalWorkspace(wt.id, index)
      if (
        unknownOwner ||
        (wt.hostId && (await isExcludedRemoteHostId(wt.hostId, isOwnWslHost))) ||
        (await isExcludedWorkspaceId(wt.id, index, isOwnWslHost, { explicitHostId: host }))
      ) {
        throw forbiddenRemoteHostError()
      }
      const resolvedHost = host ?? LOCAL_EXECUTION_HOST_ID
      pinnedWorktrees.set(`${resolvedHost}|${wt.id}`, {
        kind: 'worktree',
        worktreeId: wt.id,
        selector: `id:${wt.id}`,
        hostId: resolvedHost
      })
    }
  }
  if (pinnedWorktrees.size === 1 && matchedFolders.length === 0) {
    return [...pinnedWorktrees.values()][0]!
  }
  if (pinnedWorktrees.size === 0 && matchedFolders.length === 1) {
    return matchedFolders[0]!
  }
  if (pinnedWorktrees.size === 0 && matchedFolders.length === 0 && exact) {
    const fromMeta = await findExactAllowedWorktreeMeta(
      exact.id,
      exact.repoId,
      effectiveHostId,
      index,
      isOwnWslHost
    )
    if (fromMeta) {
      return fromMeta
    }
  }
  throw forbiddenRemoteHostError()
}

export async function assertRunContextAndTargetsAllowed(
  obj: Row,
  runtime: RemoteHostAdmissionRuntime,
  index: ExcludedStoreIndex,
  isOwnWslHost?: OwnWslHostLookup
): Promise<Row> {
  const next: Row = { ...obj }
  delete next.approvedHostId
  let approvedHostId: string | undefined
  const pinHost = (hostId: string) => {
    if (approvedHostId && approvedHostId !== hostId) {
      throw forbiddenRemoteHostError()
    }
    approvedHostId = hostId
  }
  const explicitHostId =
    nonEmptyText(obj.hostId) ?? nonEmptyText(obj.executionHostId) ?? nonEmptyText(obj.executionHost)
  if (explicitHostId && (await isExcludedRemoteHostId(explicitHostId, isOwnWslHost))) {
    throw forbiddenRemoteHostError()
  }
  const runContext = isRecordRow(obj.runContext) ? obj.runContext : null
  if (runContext) {
    const nextRc: Row = { ...runContext }
    const rcHost = nonEmptyText(runContext.hostId)
    const rcRepo = nonEmptyText(runContext.repoId)
    const rcSetup = nonEmptyText(runContext.projectHostSetupId)
    const rcWorktree = nonEmptyText(runContext.worktreeId)
    if (
      (await isExcludedRemoteHostId(rcHost, isOwnWslHost)) ||
      (rcSetup && index.excludedSetupIds.has(rcSetup)) ||
      (rcRepo && isRepoIdExcludedWithHost(rcRepo, rcHost, index))
    ) {
      throw forbiddenRemoteHostError()
    }
    if (rcHost) {
      pinHost(rcHost)
    }
    if (rcRepo) {
      const pinnedRepo = await assertRepoSelectorAllowed(rcRepo, rcHost, index, isOwnWslHost)
      nextRc.repoId = pinnedRepo.repoId
      nextRc.hostId = pinnedRepo.hostId
      pinHost(pinnedRepo.hostId)
    }
    if (rcWorktree) {
      const pinnedWs = await assertWorkspaceSelectorAllowed(
        rcWorktree,
        rcHost,
        runtime,
        index,
        isOwnWslHost
      )
      nextRc.worktreeId = pinnedWs.worktreeId
      nextRc.hostId = pinnedWs.hostId
      pinHost(pinnedWs.hostId)
    }
    next.runContext = nextRc
  }
  const repo = nonEmptyText(obj.repo) ?? nonEmptyText(obj.repoId)
  if (repo) {
    const pinnedRepo = await assertRepoSelectorAllowed(
      repo,
      nonEmptyText(obj.repoHostId) ?? explicitHostId,
      index,
      isOwnWslHost
    )
    pinHost(pinnedRepo.hostId)
    if (nonEmptyText(obj.repo)) {
      next.repo = `id:${pinnedRepo.repoId}`
    }
    if (nonEmptyText(obj.repoId)) {
      next.repoId = pinnedRepo.repoId
    }
  }
  const workspaceKey = nonEmptyText(obj.workspace)
    ? 'workspace'
    : nonEmptyText(obj.workspaceId)
      ? 'workspaceId'
      : nonEmptyText(obj.worktreeId)
        ? 'worktreeId'
        : nonEmptyText(obj.worktree)
          ? 'worktree'
          : null
  if (workspaceKey) {
    const pinnedWs = await assertWorkspaceSelectorAllowed(
      nonEmptyText(obj[workspaceKey])!,
      explicitHostId,
      runtime,
      index,
      isOwnWslHost
    )
    pinHost(pinnedWs.hostId)
    next[workspaceKey] =
      workspaceKey === 'workspace' || workspaceKey === 'worktree'
        ? pinnedWs.selector
        : pinnedWs.worktreeId
  }
  if (approvedHostId) {
    next.approvedHostId = approvedHostId
  }
  return next
}
