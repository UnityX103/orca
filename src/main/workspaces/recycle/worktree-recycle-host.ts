import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import type { CreateWorktreeArgs } from '../../../shared/worktree/create-types'
import {
  getRepoExecutionHostId,
  getRepoRoutingConnectionId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import {
  worktreeRecycleSettings,
  type WorktreeRecycleAvailability
} from '../../../shared/worktree/recycle/worktree-recycle-types'
import type { GitWorktreeExecOptions } from '../../git/worktrees/worktree-operation-options'
import type { WorktreeCreatePathClaim } from '../creation/worktree-create-in-flight'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { composeWorktreeId, splitWorktreeId } from '../../../shared/worktree/id'
import { readWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'
import { getRecycleEntry, withRecycleJournal, writeRecycleEntry } from './worktree-recycle-journal'
import type { RecycleInstanceReader } from './worktree-recycle-recovery'
import { isWorktreePathReserved } from '../creation/reserved-worktree-path'
import { selectIdleRecycleEntries } from './worktree-recycle-pool'
import { assertHostRecyclePathUnused } from './worktree-recycle-occupancy'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { isWorktreePathMissing } from '../removal/worktree-removal-safety'
import {
  nativeWorktreeRecycleHostStatus,
  type RecycleHostSettings
} from './worktree-recycle-host-setting'

export function nativeRecycleHostGate(
  repo: Repo,
  options: GitWorktreeExecOptions,
  settings: RecycleHostSettings
): WorktreeRecycleAvailability['hostGate'] {
  if (
    getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
    getRepoRoutingConnectionId(repo) ||
    isFolderRepo(repo) ||
    options.wslDistro ||
    isWslUncPath(repo.path)
  ) {
    return 'unsupported'
  }
  return nativeWorktreeRecycleHostStatus(settings).gate
}

export function describeRecycleAvailability({
  repo,
  hostGate
}: {
  repo: Repo
  hostGate: WorktreeRecycleAvailability['hostGate']
}): WorktreeRecycleAvailability {
  const { enabled, idleLimit } = worktreeRecycleSettings(repo.worktreeRecycle)
  return { hostGate, projectEnabled: enabled, idleLimit }
}

function eligibleRecycleRepo(
  repo: Repo,
  options: GitWorktreeExecOptions,
  root: string,
  hostSettings: RecycleHostSettings
): boolean {
  const settings = worktreeRecycleSettings(repo.worktreeRecycle)
  return (
    settings.enabled &&
    settings.idleLimit > 0 &&
    nativeRecycleHostGate(repo, options, hostSettings) === 'enabled' &&
    !isWslUncPath(root)
  )
}

export async function createdRecycleCheckoutProof(
  repo: Repo,
  options: GitWorktreeExecOptions,
  path: string,
  settings: RecycleHostSettings
): Promise<WorktreeMeta['recycleCheckoutProof']> {
  if (nativeRecycleHostGate(repo, options, settings) !== 'enabled') {
    return undefined
  }
  const { captureRecycleCheckoutProof } = await import('./worktree-recycle-git')
  return captureRecycleCheckoutProof(path).catch((error: unknown) => {
    console.warn('[worktree-recycle] Could not verify new checkout identity', error)
    return undefined
  })
}

export function recycledCheckoutAvailable(args: {
  store: Pick<RuntimeStore, 'getProfileStorageDirectory'> & { getSettings(): RecycleHostSettings }
  repo: Repo
  root: string
  options: GitWorktreeExecOptions
}): boolean {
  const { repo, root } = args
  const directory = args.store.getProfileStorageDirectory?.()
  return Boolean(
    directory &&
    eligibleRecycleRepo(repo, args.options, root, args.store.getSettings()) &&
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
  acceptsPath?: (path: string) => boolean
}) {
  const { repo, root, store } = args
  const directory = store.getProfileStorageDirectory?.()
  if (
    !directory ||
    !args.supportedCreate ||
    (args.branchIntent !== undefined && args.branchIntent !== 'create-new') ||
    !eligibleRecycleRepo(repo, args.options, root, store.getSettings())
  ) {
    return
  }
  const { reserveRecycledCheckout } = await import('./worktree-recycle-claim')
  const { recoverRecycleTransactions } = await import('./worktree-recycle-recovery')
  await recoverRecycleTransactions(directory, recycleInstanceReader(store))
  return reserveRecycledCheckout({
    directory,
    repo,
    scope: { repoId: repo.id, repoPath: repo.path, root },
    branch: args.branch,
    baseRef: args.baseRef,
    canClaim: (path, physicalPath) =>
      args.acceptsPath?.(path) !== false &&
      !isWorktreePathReserved(store, repo, path) &&
      args.pathClaim.claim(physicalPath),
    releasePath: args.pathClaim.release,
    assertUnused: assertHostRecyclePathUnused
  })
}

export function isReservedWorktreeCreatePath(
  store: Pick<RuntimeStore, 'getProfileStorageDirectory' | 'getAllWorktreeMeta'> | undefined,
  repo: Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>,
  path: string
): boolean {
  const directory = store?.getProfileStorageDirectory?.()
  const entry =
    directory && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
      ? getRecycleEntry(directory, repo.id, path)
      : undefined
  return isWorktreePathReserved(store, repo, path) || Boolean(entry && entry.phase !== 'evicted')
}

export function recycleInstanceReader(store: RuntimeStore): RecycleInstanceReader {
  return ({ scope, checkout }) =>
    readWorktreeMetaForHost(
      store,
      composeWorktreeId(scope.repoId, checkout.path),
      LOCAL_EXECUTION_HOST_ID
    )
}

export async function retireActiveRecyclePath(
  store: Pick<RuntimeStore, 'getProfileStorageDirectory'>,
  worktreeId: string,
  instanceId: string | undefined
): Promise<void> {
  const directory = store.getProfileStorageDirectory?.()
  const target = splitWorktreeId(worktreeId)
  if (!directory || !target || !instanceId) {
    return
  }
  const current = getRecycleEntry(directory, target.repoId, target.worktreePath)
  if (current?.phase !== 'active' || current.nextInstanceId !== instanceId) {
    return
  }
  await withRecycleJournal(directory, async () => {
    const entry = getRecycleEntry(directory, target.repoId, target.worktreePath)
    if (
      entry?.phase === 'active' &&
      entry.nextInstanceId === instanceId &&
      (await isWorktreePathMissing(entry.checkout.path))
    ) {
      await writeRecycleEntry(directory, { ...entry, phase: 'evicted' })
    }
  })
}

export async function refreshRestoredRecycleProof(
  store: RuntimeStore,
  repo: Repo,
  path: string,
  instanceId: string | undefined,
  options: GitWorktreeExecOptions
): Promise<WorktreeMeta['recycleCheckoutProof']> {
  if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID || options.wslDistro) {
    return
  }
  const directory = store.getProfileStorageDirectory?.()
  const entry = directory ? getRecycleEntry(directory, repo.id, path) : undefined
  if (!entry || entry.phase === 'evicted') {
    return createdRecycleCheckoutProof(repo, options, path, store.getSettings())
  }
  if (!directory || entry.phase !== 'active' || entry.nextInstanceId !== instanceId) {
    throw new Error('workspace_instance_changed')
  }
  return withRecycleJournal(directory, async () => {
    const { pinRecycleCheckout } = await import('./worktree-recycle-git')
    const { checkout, git } = await pinRecycleCheckout(entry.scope, path)
    if (git.locked || !git.branch.startsWith('refs/heads/')) {
      throw new Error('The restored checkout has an unexpected Git lock or branch.')
    }
    await writeRecycleEntry(directory, { ...entry, checkout })
    return { directoryIdentity: checkout.identity, marker: checkout.marker }
  })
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
