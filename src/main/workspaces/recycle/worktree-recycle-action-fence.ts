import type { Worktree } from '../../../shared/worktree/types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  composeWorktreeId,
  splitWorktreeId,
  worktreeIdentityKey
} from '../../../shared/worktree/id'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import {
  readAllWorktreeMetaForHost,
  type HostQualifiedWorktreeMetaStore
} from '../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { resolveCreatePathAlias } from '../creation/worktree-create-in-flight'
import { assertRecycleInstance, recycleRequestInstance } from './worktree-recycle-host'
import { readRecycleEntries, recycleEntryTrackedPaths } from './worktree-recycle-journal'
import { pathInsideRecycleWorkspace } from './worktree-recycle-path-comparison'

const inFlightWorkspaceActions = new Map<string, number>()
const inFlightLocalFilePaths = new Map<string, number>()
const MAX_META_ALIAS_PASSES = 3

async function holdActions<T>(
  actions: Map<string, number>,
  keys: readonly string[],
  action: () => Promise<T>
): Promise<T> {
  for (const key of keys) {
    actions.set(key, (actions.get(key) ?? 0) + 1)
  }
  try {
    return await action()
  } finally {
    for (const key of keys) {
      const remaining = (actions.get(key) ?? 1) - 1
      if (remaining > 0) {
        actions.set(key, remaining)
      } else {
        actions.delete(key)
      }
    }
  }
}

export async function withRecycleScopedWorkspaceAction<T>(
  store: RuntimeStore,
  worktree: Pick<Worktree, 'id' | 'hostId' | 'identity'>,
  selector: string,
  expectedInstanceId: string | undefined,
  action: () => Promise<T>
): Promise<T> {
  if (worktree.hostId && worktree.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return action()
  }
  assertRecycleInstance(
    store,
    worktree.id,
    worktree.hostId,
    recycleRequestInstance(selector, worktree, expectedInstanceId)
  )
  return holdActions(inFlightWorkspaceActions, [worktreeIdentityKey(worktree.id)], action)
}

export function assertNoRecycleScopedWorkspaceAction(worktreeId: string, path?: string): void {
  if (
    inFlightWorkspaceActions.has(worktreeIdentityKey(worktreeId)) ||
    (path &&
      [...inFlightLocalFilePaths.keys()].some((file) => pathInsideRecycleWorkspace(path, file)))
  ) {
    throw new Error('A workspace operation is still running. Retry recycling when it finishes.')
  }
}

type FenceMetaStore = Parameters<typeof assertRecycleInstance>[0] &
  Partial<Pick<HostQualifiedWorktreeMetaStore, 'getAllWorktreeMeta' | 'getAllWorktreeMetaForHost'>>

function readLocalHostMetaSnapshot(store: FenceMetaStore): Record<string, WorktreeMeta> | null {
  if (store.getAllWorktreeMetaForHost) {
    return store.getAllWorktreeMetaForHost(LOCAL_EXECUTION_HOST_ID)
  }
  if (store.getAllWorktreeMeta) {
    return readAllWorktreeMetaForHost(
      { getAllWorktreeMeta: store.getAllWorktreeMeta },
      LOCAL_EXECUTION_HOST_ID
    )
  }
  return null
}

async function warmLocalMetaAliasCache(
  store: FenceMetaStore,
  aliasByPath: Map<string, string>
): Promise<Record<string, WorktreeMeta> | null> {
  for (let pass = 0; pass < MAX_META_ALIAS_PASSES; pass += 1) {
    const snapshot = readLocalHostMetaSnapshot(store)
    if (!snapshot) {
      return null
    }
    const missingPaths: string[] = []
    for (const [worktreeId, meta] of Object.entries(snapshot)) {
      if (meta.archivedCheckout || (meta.hostId && meta.hostId !== LOCAL_EXECUTION_HOST_ID)) {
        continue
      }
      const parsed = splitWorktreeId(worktreeId)
      if (parsed && !aliasByPath.has(parsed.worktreePath)) {
        missingPaths.push(parsed.worktreePath)
      }
    }
    if (missingPaths.length === 0) {
      return snapshot
    }
    await Promise.all(
      missingPaths.map(async (worktreePath) => {
        aliasByPath.set(worktreePath, await resolveCreatePathAlias(worktreePath))
      })
    )
  }
  // If metadata keeps mutating across alias resolution passes, fail closed after final sync check.
  return readLocalHostMetaSnapshot(store)
}

export async function withLocalRecycleFileAction<T>(
  store: FenceMetaStore,
  paths: readonly string[],
  expectedInstanceId: string | undefined,
  action: () => Promise<T>
): Promise<T> {
  const directory = store.getProfileStorageDirectory?.()
  if (!directory) {
    return action()
  }
  const resolvedTargets = await Promise.all(
    paths.map(async (raw) => {
      const alias = await resolveCreatePathAlias(raw)
      return { raw, candidates: alias === raw ? [raw] : [raw, alias] }
    })
  )
  const metaAliasByPath = new Map<string, string>()
  await warmLocalMetaAliasCache(store, metaAliasByPath)

  // Re-read journal and local-host metadata synchronously after all awaits so no stale instanceId can pass.
  const entries = readRecycleEntries(directory)
  const latestLocalMeta = readLocalHostMetaSnapshot(store)
  const holdKeys = new Set<string>()
  for (const { candidates } of resolvedTargets) {
    for (const candidate of candidates) {
      holdKeys.add(candidate)
    }
    const matched = entries.filter((entry) =>
      recycleEntryTrackedPaths(entry).some((root) =>
        candidates.some((candidate) => pathInsideRecycleWorkspace(root, candidate))
      )
    )
    if (matched.length === 0) {
      continue
    }
    const liveMatches = matched.filter((entry) => entry.phase !== 'evicted')
    if (liveMatches.length > 1) {
      throw new Error('workspace_instance_changed')
    }
    if (liveMatches.length === 1) {
      const owner = liveMatches[0]
      assertRecycleInstance(
        store,
        composeWorktreeId(owner.scope.repoId, owner.checkout.path),
        LOCAL_EXECUTION_HOST_ID,
        expectedInstanceId
      )
      continue
    }
    if (latestLocalMeta) {
      const evictedRoots = matched.flatMap((entry) => recycleEntryTrackedPaths(entry))
      const sameRootOwners: WorktreeMeta[] = []
      for (const [worktreeId, meta] of Object.entries(latestLocalMeta)) {
        if (meta.archivedCheckout || (meta.hostId && meta.hostId !== LOCAL_EXECUTION_HOST_ID)) {
          continue
        }
        const parsed = splitWorktreeId(worktreeId)
        if (!parsed) {
          continue
        }
        const alias = metaAliasByPath.get(parsed.worktreePath)
        if (alias === undefined) {
          // A new local workspace appeared after warming aliases; fail closed rather than trust partial state.
          throw new Error('workspace_instance_changed')
        }
        const ownerRoots =
          alias === parsed.worktreePath ? [parsed.worktreePath] : [parsed.worktreePath, alias]
        if (
          ownerRoots.some((ownerRoot) =>
            evictedRoots.some((evictedRoot) => areWorktreePathsEqual(ownerRoot, evictedRoot))
          )
        ) {
          sameRootOwners.push(meta)
        }
      }
      if (
        sameRootOwners.length === 1 &&
        Boolean(expectedInstanceId) &&
        sameRootOwners[0].instanceId === expectedInstanceId
      ) {
        continue
      }
      throw new Error('workspace_instance_changed')
    }
    if (matched.length > 1) {
      throw new Error('workspace_instance_changed')
    }
    const onlyEvicted = matched[0]
    assertRecycleInstance(
      store,
      composeWorktreeId(onlyEvicted.scope.repoId, onlyEvicted.checkout.path),
      LOCAL_EXECUTION_HOST_ID,
      expectedInstanceId
    )
  }
  return holdActions(inFlightLocalFilePaths, [...holdKeys], action)
}
