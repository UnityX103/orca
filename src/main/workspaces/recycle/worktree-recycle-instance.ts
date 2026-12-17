import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { splitWorktreeId } from '../../../shared/worktree/id'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { readAllWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { getRecycleEntry } from './worktree-recycle-journal'

type LocalMetaReadStore = Pick<RuntimeStore, 'getAllWorktreeMeta'> & {
  getAllWorktreeMetaForHost?: (executionHostId: ExecutionHostId) => Record<string, WorktreeMeta>
}

function readLocalMetaForRecycle(
  store: LocalMetaReadStore | undefined
): Record<string, WorktreeMeta> {
  return store ? readAllWorktreeMetaForHost(store, LOCAL_EXECUTION_HOST_ID) : {}
}

export function hasLocalWorktreeMetaAtPath(
  store: LocalMetaReadStore | undefined,
  worktreePath: string,
  aliasPath?: string
): boolean {
  const targets =
    aliasPath && aliasPath !== worktreePath ? [worktreePath, aliasPath] : [worktreePath]
  return Object.entries(readLocalMetaForRecycle(store)).some(([worktreeId, meta]) => {
    if (meta.hostId && meta.hostId !== LOCAL_EXECUTION_HOST_ID) {
      return false
    }
    const parsed = splitWorktreeId(worktreeId)
    return parsed
      ? targets.some((target) => areWorktreePathsEqual(parsed.worktreePath, target))
      : false
  })
}

export async function hasLocalWorktreeMetaAtPathAsync(
  store: LocalMetaReadStore | undefined,
  worktreePath: string,
  aliasPath?: string
): Promise<boolean> {
  const { resolveCreatePathAlias } = await import('../creation/worktree-create-in-flight')
  const resolved = aliasPath ?? (await resolveCreatePathAlias(worktreePath))
  const targets = resolved !== worktreePath ? [worktreePath, resolved] : [worktreePath]
  for (const [worktreeId, meta] of Object.entries(readLocalMetaForRecycle(store))) {
    if (meta.hostId && meta.hostId !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    const parsed = splitWorktreeId(worktreeId)
    if (!parsed) {
      continue
    }
    if (targets.some((target) => areWorktreePathsEqual(parsed.worktreePath, target))) {
      return true
    }
    const metaAlias = await resolveCreatePathAlias(parsed.worktreePath)
    if (
      metaAlias !== parsed.worktreePath &&
      targets.some((target) => areWorktreePathsEqual(metaAlias, target))
    ) {
      return true
    }
  }
  return false
}

export function assertRecycleInstance(
  store: Pick<RuntimeStore, 'getProfileStorageDirectory'> & {
    getWorktreeMetaForHost?: (
      id: string,
      hostId: ExecutionHostId
    ) => Pick<WorktreeMeta, 'instanceId'> | undefined
  },
  worktreeId: string,
  hostId: string | undefined,
  expectedInstanceId: string | undefined
): void {
  if (hostId && hostId !== LOCAL_EXECUTION_HOST_ID) {
    return
  }
  const directory = store.getProfileStorageDirectory?.()
  const target = splitWorktreeId(worktreeId)
  if (!target) {
    return
  }
  const entry = directory
    ? getRecycleEntry(directory, target.repoId, target.worktreePath)
    : undefined
  const current = store.getWorktreeMetaForHost?.(worktreeId, LOCAL_EXECUTION_HOST_ID)?.instanceId
  if (!entry) {
    if (current && expectedInstanceId && current !== expectedInstanceId) {
      throw new Error('workspace_instance_changed')
    }
    return
  }
  if (
    !expectedInstanceId ||
    current !== expectedInstanceId ||
    (entry.phase !== 'evicted' && (entry.phase !== 'active' || entry.nextInstanceId !== current))
  ) {
    throw new Error('workspace_instance_changed')
  }
}

export function requiresRecycledWorkspaceInstance(
  store: Pick<RuntimeStore, 'getProfileStorageDirectory'>,
  worktreeId: string,
  hostId: string | undefined
): boolean {
  const target = splitWorktreeId(worktreeId)
  const directory = store.getProfileStorageDirectory?.()
  return Boolean(
    (!hostId || hostId === LOCAL_EXECUTION_HOST_ID) &&
    directory &&
    target &&
    getRecycleEntry(directory, target.repoId, target.worktreePath)
  )
}

export function recycleRequestInstance(
  selector: string,
  worktree: Pick<Worktree, 'identity'>,
  expectedInstanceId: string | undefined
): string | undefined {
  return (
    expectedInstanceId ??
    (worktree.identity && selector === `identity:${worktree.identity.key}`
      ? worktree.identity.instanceId
      : undefined)
  )
}

export function assertRecycleRequestInstance(
  store: Parameters<typeof assertRecycleInstance>[0] | null,
  repo: Repo,
  worktree: Pick<Worktree, 'id' | 'identity' | 'hostId'>,
  selector: string,
  options: { checkRecycleInstance?: boolean; expectedInstanceId?: string }
): void {
  if (options.checkRecycleInstance && store) {
    assertRecycleInstance(
      store,
      worktree.id,
      worktree.hostId ?? getRepoExecutionHostId(repo),
      recycleRequestInstance(selector, worktree, options.expectedInstanceId)
    )
  }
}
