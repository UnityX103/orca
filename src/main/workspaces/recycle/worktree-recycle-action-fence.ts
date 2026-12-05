import type { Worktree } from '../../../shared/worktree/types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { composeWorktreeId, worktreeIdentityKey } from '../../../shared/worktree/id'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { containsPath, getPathOps } from '../removal/worktree-removal-home-guard'
import { assertRecycleInstance, recycleRequestInstance } from './worktree-recycle-host'
import { readRecycleEntries } from './worktree-recycle-journal'

const inFlightWorkspaceActions = new Map<string, number>()
const inFlightLocalFilePaths = new Map<string, number>()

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

function pathInsideWorkspace(root: string, path: string): boolean {
  return containsPath(root.normalize('NFC'), path.normalize('NFC'), getPathOps(root, path))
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
    (path && [...inFlightLocalFilePaths.keys()].some((file) => pathInsideWorkspace(path, file)))
  ) {
    throw new Error('A workspace operation is still running. Retry recycling when it finishes.')
  }
}

export async function withLocalRecycleFileAction<T>(
  store: Parameters<typeof assertRecycleInstance>[0],
  paths: readonly string[],
  expectedInstanceId: string | undefined,
  action: () => Promise<T>
): Promise<T> {
  const directory = store.getProfileStorageDirectory?.()
  if (!directory) {
    return action()
  }
  for (const entry of readRecycleEntries(directory)) {
    const { checkout, scope } = entry
    if (
      [checkout.path, checkout.physicalPath].some((root) =>
        paths.some((path) => pathInsideWorkspace(root, path))
      )
    ) {
      assertRecycleInstance(
        store,
        composeWorktreeId(scope.repoId, checkout.path),
        LOCAL_EXECUTION_HOST_ID,
        expectedInstanceId
      )
    }
  }
  return holdActions(inFlightLocalFilePaths, paths, action)
}
