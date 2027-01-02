import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { folderIdOfSelector } from '../../../../shared/workspace/identity/workspace-scope'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { ptyWorkspaceOf } from '../../terminal/records/pty-audience'
import { parseExactWorktreeIdSelector } from '../../workspaces/catalog/runtime-worktree-selection'
import {
  forbiddenRemoteHostError,
  isExcludedRemoteHostId,
  isExcludedWorkspaceId,
  isProvenLocalWorkspace,
  isRecordRow,
  nonEmptyText,
  stripIdPrefix,
  type ExcludedStoreIndex,
  type OwnWslHostLookup
} from './device-remote-host-index'
import { collectExcludedStoreIndex } from './device-remote-host-store-index'
import {
  findExactAllowedWorktreeMeta,
  matchResolvedWorktrees,
  resolveAllowedFolders
} from './device-remote-host-selector-match'
import {
  ptyExecutionHostMetadataOf,
  resolveTerminalPtyId,
  type TerminalAdmissionRuntime
} from './device-remote-host-terminal-admission'

export type SessionTabsGuardRuntime = TerminalAdmissionRuntime &
  Partial<Pick<OrcaRuntimeService, 'listResolvedWorktreesForAdmission' | 'workspaceRows'>>

export type SessionTabsGuardContext = {
  runtime: SessionTabsGuardRuntime
  devicePolicy?: { policy: { excludeRemoteHosts?: boolean }; isOwnWslHost?: OwnWslHostLookup }
}

export function needsSessionTabsUpdateGuard(
  context: SessionTabsGuardContext,
  rawParams: unknown
): boolean {
  const approvedHostId = isRecordRow(rawParams) ? nonEmptyText(rawParams.approvedHostId) : undefined
  return Boolean(context.devicePolicy?.policy.excludeRemoteHosts) || Boolean(approvedHostId)
}

async function resolveAllowedPtyHost(
  runtime: SessionTabsGuardRuntime,
  ptyId: string,
  approvedHostId: string | undefined,
  index: ExcludedStoreIndex,
  isOwnWslHost: OwnWslHostLookup | undefined,
  requireKnownOwner: boolean
): Promise<string | undefined> {
  const meta = ptyExecutionHostMetadataOf(runtime, ptyId)
  const ptyHost = meta?.executionHostId
  if (ptyHost) {
    if (
      (await isExcludedRemoteHostId(ptyHost, isOwnWslHost)) ||
      (approvedHostId && ptyHost !== approvedHostId)
    ) {
      throw forbiddenRemoteHostError()
    }
    return ptyHost
  }
  const ptyWs = ptyWorkspaceOf(ptyId)
  if (
    ptyWs &&
    (await isExcludedWorkspaceId(ptyWs, index, isOwnWslHost, { explicitHostId: approvedHostId }))
  ) {
    throw forbiddenRemoteHostError()
  }
  if (ptyWs && isProvenLocalWorkspace(ptyWs, index)) {
    if (approvedHostId && approvedHostId !== LOCAL_EXECUTION_HOST_ID) {
      throw forbiddenRemoteHostError()
    }
    return LOCAL_EXECUTION_HOST_ID
  }
  if (requireKnownOwner || meta) {
    throw forbiddenRemoteHostError()
  }
  return undefined
}

async function assertTabAllowed(
  runtime: SessionTabsGuardRuntime,
  tab: unknown,
  approvedHostId: string | undefined,
  index: ExcludedStoreIndex,
  isOwnWslHost: OwnWslHostLookup | undefined
): Promise<void> {
  if (!isRecordRow(tab)) {
    return
  }
  const envId = nonEmptyText(tab.hostRuntimeEnvironmentId)
  if (envId) {
    const envHost = `runtime:${encodeURIComponent(envId)}`
    if (
      (await isExcludedRemoteHostId(envHost, isOwnWslHost)) ||
      (approvedHostId && envHost !== approvedHostId)
    ) {
      throw forbiddenRemoteHostError()
    }
  }
  const ptyId = nonEmptyText(tab.ptyId)
  const ptyHost = ptyId
    ? await resolveAllowedPtyHost(runtime, ptyId, approvedHostId, index, isOwnWslHost, false)
    : undefined

  // Always resolve tab.terminal (plus legacy handle fields) independently even when ptyId is present.
  for (const handleKey of ['terminal', 'terminalHandle', 'handle'] as const) {
    const handle = nonEmptyText(tab[handleKey])
    if (!handle) {
      continue
    }
    const handlePtyId = resolveTerminalPtyId(runtime, handle)
    if (!handlePtyId) {
      throw forbiddenRemoteHostError()
    }
    const handleHost = await resolveAllowedPtyHost(
      runtime,
      handlePtyId,
      approvedHostId,
      index,
      isOwnWslHost,
      true
    )
    if (!handleHost || (ptyHost && handleHost !== ptyHost)) {
      throw forbiddenRemoteHostError()
    }
  }

  if (isRecordRow(tab.parentLayout) && isRecordRow(tab.parentLayout.ptyIdsByLeafId)) {
    for (const value of Object.values(tab.parentLayout.ptyIdsByLeafId)) {
      const leafPty = nonEmptyText(value)
      if (!leafPty) {
        continue
      }
      const leafHost = await resolveAllowedPtyHost(
        runtime,
        leafPty,
        approvedHostId,
        index,
        isOwnWslHost,
        false
      )
      if (ptyHost && leafHost && leafHost !== ptyHost) {
        throw forbiddenRemoteHostError()
      }
    }
  }
}

/** Re-verifies session.tabs.subscribe target, approved host, tab.terminal handles, and PTYs before side effects/snapshots. */
export async function assertSessionTabsSubscriptionAllowed(
  context: SessionTabsGuardContext,
  worktreeSelector: string,
  rawParams: unknown,
  tabs?: readonly unknown[]
): Promise<void> {
  const approvedHostId = isRecordRow(rawParams) ? nonEmptyText(rawParams.approvedHostId) : undefined
  if (!needsSessionTabsUpdateGuard(context, rawParams)) {
    return
  }
  const isOwnWslHost = context.devicePolicy?.isOwnWslHost
  if (approvedHostId && (await isExcludedRemoteHostId(approvedHostId, isOwnWslHost))) {
    throw forbiddenRemoteHostError()
  }
  const unprefixed = stripIdPrefix(worktreeSelector)
  const qualifiedHost = getExecutionHostIdFromWorktreeHostIdentity(unprefixed)
  if (
    qualifiedHost &&
    ((await isExcludedRemoteHostId(qualifiedHost, isOwnWslHost)) ||
      (approvedHostId && qualifiedHost !== approvedHostId))
  ) {
    throw forbiddenRemoteHostError()
  }
  const inner = isWorktreeHostIdentity(unprefixed)
    ? getWorktreeIdFromHostIdentity(unprefixed)
    : worktreeSelector
  const index = await collectExcludedStoreIndex(context.runtime, isOwnWslHost)
  const folderId = folderIdOfSelector(inner)
  if (folderId !== undefined) {
    const folders = index.folderCatalog.folderWorkspaces.filter((f) => f.id === folderId)
    const allowed = await resolveAllowedFolders(folders, approvedHostId, index, isOwnWslHost)
    if (allowed.length !== 1 || (approvedHostId && allowed[0]!.hostId !== approvedHostId)) {
      throw forbiddenRemoteHostError()
    }
  } else {
    const worktrees = context.runtime.listResolvedWorktreesForAdmission
      ? await context.runtime.listResolvedWorktreesForAdmission()
      : (context.runtime.workspaceRows?.resolvedWorktrees?.() ?? null)
    const matched = Array.isArray(worktrees) ? matchResolvedWorktrees(inner, worktrees) : []
    if (matched.length > 0) {
      for (const wt of matched) {
        if (!wt.hostId || (await isExcludedRemoteHostId(wt.hostId, isOwnWslHost))) {
          throw forbiddenRemoteHostError()
        }
        if (
          await isExcludedWorkspaceId(wt.id, index, isOwnWslHost, { explicitHostId: wt.hostId })
        ) {
          throw forbiddenRemoteHostError()
        }
      }
      if (approvedHostId && !matched.some((wt) => wt.hostId === approvedHostId)) {
        throw forbiddenRemoteHostError()
      }
    } else {
      const exact = parseExactWorktreeIdSelector(inner)
      const fromMeta = exact
        ? await findExactAllowedWorktreeMeta(
            exact.id,
            exact.repoId,
            approvedHostId,
            index,
            isOwnWslHost
          )
        : null
      if (!fromMeta || (approvedHostId && fromMeta.hostId !== approvedHostId)) {
        throw forbiddenRemoteHostError()
      }
    }
  }
  for (const tab of tabs ?? []) {
    await assertTabAllowed(context.runtime, tab, approvedHostId, index, isOwnWslHost)
  }
}

type ProjectedTabsLike = { tabs: readonly unknown[] } | { snapshot: { tabs: readonly unknown[] } }
const projectedTabsOf = (p: ProjectedTabsLike) => ('tabs' in p ? p.tabs : p.snapshot.tabs)

/** Verifies both raw and projected tabs of an initial snapshot before registration/emit. */
export async function verifySessionTabsSnapshot<
  TSnapshot extends { worktree: string; tabs: readonly unknown[] },
  TProjected extends ProjectedTabsLike
>(
  context: SessionTabsGuardContext,
  snapshot: TSnapshot,
  params: unknown,
  projectSnapshot: (snapshot: TSnapshot) => TProjected
): Promise<TProjected> {
  await assertSessionTabsSubscriptionAllowed(context, snapshot.worktree, params, snapshot.tabs)
  const projected = projectSnapshot(snapshot)
  const projectedTabs = projectedTabsOf(projected)
  if (projectedTabs !== snapshot.tabs) {
    await assertSessionTabsSubscriptionAllowed(context, snapshot.worktree, params, projectedTabs)
  }
  return projected
}

/** Serializes post-snapshot updates so raw and projected tabs are re-verified in order before caching/emitting. */
export function createOrderedSessionTabsUpdateDeliverer<
  TSnapshot extends { worktree: string; tabs: readonly unknown[] },
  TProjected extends ProjectedTabsLike
>(args: {
  context: SessionTabsGuardContext
  params: unknown
  isReleased: () => boolean
  onRejected: () => void
  projectSnapshot: (snapshot: TSnapshot) => TProjected
  deliver: (snapshot: TSnapshot, projected: TProjected) => void
}): (snapshot: TSnapshot) => void {
  const { context, params, isReleased, onRejected, projectSnapshot, deliver } = args
  if (!needsSessionTabsUpdateGuard(context, params)) {
    return (snapshot) => {
      if (!isReleased()) {
        deliver(snapshot, projectSnapshot(snapshot))
      }
    }
  }
  let queue: Promise<void> = Promise.resolve()
  let blocked = false
  return (snapshot) => {
    if (blocked || isReleased()) {
      return
    }
    queue = queue.then(async () => {
      if (blocked || isReleased()) {
        return
      }
      let projected: TProjected
      try {
        await assertSessionTabsSubscriptionAllowed(
          context,
          snapshot.worktree,
          params,
          snapshot.tabs
        )
        if (blocked || isReleased()) {
          return
        }
        projected = projectSnapshot(snapshot)
        const projectedTabs = projectedTabsOf(projected)
        if (projectedTabs !== snapshot.tabs) {
          await assertSessionTabsSubscriptionAllowed(
            context,
            snapshot.worktree,
            params,
            projectedTabs
          )
        }
      } catch {
        blocked = true
        onRejected()
        return
      }
      if (blocked || isReleased()) {
        return
      }
      deliver(snapshot, projected)
    })
  }
}
