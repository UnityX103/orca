import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import type { CreateWorktreeArgs } from '../../../shared/worktree/create-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { worktreeRecycleSettings } from '../../../shared/worktree/recycle/worktree-recycle-types'
import type { GitWorktreeExecOptions } from '../../git/worktrees/worktree-operation-options'
import type { WorktreeCreatePathClaim } from '../creation/worktree-create-in-flight'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { getRecycleEntry } from './worktree-recycle-journal'
import { isWorktreePathReserved } from '../creation/reserved-worktree-path'
import { splitWorktreeId } from '../../../shared/worktree/id'
import { selectIdleRecycleEntries } from './worktree-recycle-pool'
import { assertHostRecyclePathUnused } from './worktree-recycle-occupancy'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'

export function nativeRecycleHostAvailable(repo: Repo, options: GitWorktreeExecOptions): boolean {
  // Legacy path-only dispatch and session surfaces still need instance fencing before this ships.
  return (
    process.env.ORCA_EXPERIMENTAL_WORKTREE_RECYCLE === '1' &&
    (process.platform === 'win32' || process.platform === 'darwin') &&
    getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
    !isFolderRepo(repo) &&
    !options.wslDistro &&
    !isWslUncPath(repo.path)
  )
}

function eligibleRecycleRepo(repo: Repo, options: GitWorktreeExecOptions, root: string): boolean {
  const settings = worktreeRecycleSettings(repo.worktreeRecycle)
  return (
    settings.enabled &&
    settings.idleLimit > 0 &&
    nativeRecycleHostAvailable(repo, options) &&
    !isWslUncPath(root)
  )
}

export async function createdRecycleCheckoutProof(
  repo: Repo,
  options: GitWorktreeExecOptions,
  path: string
): Promise<WorktreeMeta['recycleCheckoutProof']> {
  if (!nativeRecycleHostAvailable(repo, options) || !repo.worktreeRecycle?.enabled) {
    return undefined
  }
  const { captureRecycleCheckoutProof } = await import('./worktree-recycle-git')
  return captureRecycleCheckoutProof(path).catch((error: unknown) => {
    console.warn('[worktree-recycle] Could not verify new checkout identity', error)
    return undefined
  })
}

export function recycledCheckoutAvailable(args: {
  store: Pick<RuntimeStore, 'getProfileStorageDirectory'>
  repo: Repo
  root: string
  options: GitWorktreeExecOptions
}): boolean {
  const { repo, root } = args
  const directory = args.store.getProfileStorageDirectory?.()
  return Boolean(
    directory &&
    eligibleRecycleRepo(repo, args.options, root) &&
    selectIdleRecycleEntries(directory, { repoId: repo.id, repoPath: repo.path, root }).length > 0
  )
}

export async function reserveHostRecycledCheckout(args: {
  store: RuntimeStore
  repo: Repo
  root: string
  options: GitWorktreeExecOptions
  branch: string
  baseRef: string
  branchIntent: CreateWorktreeArgs['branchIntent']
  supportedCreate: boolean
  pathClaim: WorktreeCreatePathClaim
}) {
  const { repo, root, store } = args
  const directory = store.getProfileStorageDirectory?.()
  if (
    !directory ||
    !args.supportedCreate ||
    (args.branchIntent !== undefined && args.branchIntent !== 'create-new') ||
    !eligibleRecycleRepo(repo, args.options, root)
  ) {
    return
  }
  const { reserveRecycledCheckout } = await import('./worktree-recycle-claim')
  const { recoverRecycleTransactions } = await import('./worktree-recycle-recovery')
  await recoverRecycleTransactions(directory)
  return reserveRecycledCheckout({
    directory,
    repo,
    scope: { repoId: repo.id, repoPath: repo.path, root },
    branch: args.branch,
    baseRef: args.baseRef,
    canClaim: (path) => !isWorktreePathReserved(store, repo, path) && args.pathClaim.claim(path),
    assertUnused: assertHostRecyclePathUnused
  })
}

export function isReservedWorktreeCreatePath(
  store: Pick<RuntimeStore, 'getProfileStorageDirectory' | 'getAllWorktreeMeta'> | undefined,
  repo: Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>,
  path: string
): boolean {
  const directory = store?.getProfileStorageDirectory?.()
  return (
    isWorktreePathReserved(store, repo, path) ||
    Boolean(
      directory &&
      getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
      getRecycleEntry(directory, repo.id, path)
    )
  )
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
  if (!entry) {
    return
  }
  const current = store.getWorktreeMetaForHost?.(worktreeId, LOCAL_EXECUTION_HOST_ID)?.instanceId
  if (
    !expectedInstanceId ||
    current !== expectedInstanceId ||
    entry.phase !== 'active' ||
    entry.nextInstanceId !== current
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
