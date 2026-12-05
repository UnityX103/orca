import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { splitWorktreeId, worktreeIdsEqual } from '../../../../shared/worktree/id'
import {
  worktreeRecycleSettings,
  type WorktreeRecycleRequest,
  type WorktreeRecycleResult,
  type WorktreeRecycleSettings,
  type WorktreePoolSelection
} from '../../../../shared/worktree/recycle/worktree-recycle-types'
import { RuntimeWorkspaceArchive } from '../archive/runtime-workspace-archive'
import {
  runWorkspaceLifecycleCommand,
  workspaceLifecycleKey
} from '../lifecycle/workspace-lifecycle-commands'
import {
  getLocalProjectWorktreeGitOptions,
  getWorktreeMirrorDistro
} from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  computeWorkspaceRootAsync,
  getWorktreePathSettings
} from '../../../ipc/worktrees/paths/worktree-logic'
import { readDefaultBaseRefWithLocalGit } from '../../../git/refs/resolution/repo-default-base-ref'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import { worktreeHostIdentity } from '../../../persistence/worktree-meta-host-identity'
import { withProjectWorktreeCreate } from '../../../workspaces/creation/worktree-create-in-flight'
import { assertNoPendingWorktreeRemovalConflict } from '../../../workspaces/removal/worktree-removal-table'
import { listStructuredSessionsForWorktree } from '../removal/structured-session-worktree-teardown'
import {
  nativeRecycleHostAvailable,
  nativeRecycleHostGate,
  describeRecycleAvailability,
  assertRecycleInstance,
  recycleInstanceReader
} from '../../../workspaces/recycle/worktree-recycle-host'
import { assertNoRecycleScopedWorkspaceAction } from '../../../workspaces/recycle/worktree-recycle-action-fence'
import { assertHostRecyclePathUnused } from '../../../workspaces/recycle/worktree-recycle-occupancy'
import {
  recyclePoolStatus,
  parkWorkspaceForRecycle
} from '../../../workspaces/recycle/worktree-recycle-pool'
import {
  resolveRecycleRule,
  validateRecycleSettings
} from '../../../workspaces/recycle/worktree-recycle-rule'
import {
  reconcilePendingRecycleEntry,
  recoverRecycleTransactions
} from '../../../workspaces/recycle/worktree-recycle-recovery'
import {
  evictRecycledWorktrees as evictPoolDirectories,
  recycleEvictionPreview
} from '../../../workspaces/recycle/worktree-recycle-eviction'

export abstract class RuntimeWorkspaceRecycle extends RuntimeWorkspaceArchive {
  private recycleProject(repoId: string) {
    const store = this.requireStore()
    const rows = store
      .getRepos()
      .filter(
        (repo) => repo.id === repoId && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
      )
    if (rows.length !== 1) {
      throw new Error('The project must be registered on this execution host.')
    }
    const [repo] = rows
    const options = getLocalProjectWorktreeGitOptions(store, repo)
    const directory = store.getProfileStorageDirectory?.()
    const hostGate = directory ? nativeRecycleHostGate(repo, options) : 'unsupported'
    return { repo, options, store, directory, hostGate, available: hostGate === 'enabled' }
  }

  getWorktreeRecycleAvailability(repoId: string) {
    return describeRecycleAvailability(this.recycleProject(repoId))
  }

  async getWorktreeRecyclePool(repoId: string, estimate?: WorktreePoolSelection[]) {
    const store = this.requireStore()
    const directory = store.getProfileStorageDirectory?.()
    const repo = store
      .getRepos()
      .find((row) => row.id === repoId && getRepoExecutionHostId(row) === LOCAL_EXECUTION_HOST_ID)
    const available = Boolean(
      repo &&
      directory &&
      nativeRecycleHostAvailable(repo, getLocalProjectWorktreeGitOptions(store, repo))
    )
    // Reading Settings must not recover pending transactions on disk.
    const pool = recyclePoolStatus(directory, (directory && repo) || { id: repoId })
    const preview = recycleEvictionPreview(pool)
    if (available && directory && estimate?.length) {
      const { estimateIdleRecycleSizes } =
        await import('../../../workspaces/recycle/worktree-recycle-size')
      await estimateIdleRecycleSizes(directory, repoId, pool, estimate)
    }
    return { ...pool, available, preview }
  }

  async setWorktreeRecycleSettings(repoId: string, updates: WorktreeRecycleSettings) {
    const { repo, store, available } = this.recycleProject(repoId)
    if (!available) {
      throw new Error('This execution host does not offer workspace recycling.')
    }
    validateRecycleSettings(updates)
    store.updateRepo(repo, { worktreeRecycle: worktreeRecycleSettings(updates) })
    await store.flushPendingOrThrowAsync?.({ drainToStableGeneration: false })
    this.notifyReposChanged()
    return this.getWorktreeRecyclePool(repoId)
  }

  async getWorktreeRecycleRule(repoId: string) {
    const { repo, available } = this.recycleProject(repoId)
    return available ? resolveRecycleRule(repo) : null
  }

  async approveWorktreeRecycleRule(repoId: string, approvedRuleHash: string): Promise<void> {
    const { repo, store, available } = this.recycleProject(repoId)
    const rule = available ? await resolveRecycleRule(repo) : null
    if (rule?.source !== 'yaml' || rule.hash !== approvedRuleHash) {
      throw new Error('The shared recycle script changed. Review it again.')
    }
    store.updateRepo(repo, { worktreeRecycleApprovedRuleHash: rule.hash })
  }

  async recycleManagedWorktree(args: WorktreeRecycleRequest): Promise<WorktreeRecycleResult> {
    const parsed = splitWorktreeId(args.worktreeId)
    if (
      !parsed ||
      (args.hostId && args.hostId !== LOCAL_EXECUTION_HOST_ID) ||
      !args.expectedInstanceId
    ) {
      throw new Error('Recycling requires the execution host’s exact workspace instance.')
    }
    const key = workspaceLifecycleKey(LOCAL_EXECUTION_HOST_ID, args.worktreeId)
    return runWorkspaceLifecycleCommand(this.workspaceLifecycle, key, {
      kind: 'delete',
      delete: {
        key: `recycle:${args.expectedInstanceId}:${args.approvedRuleHash ?? ''}`,
        force: false,
        label: args.worktreeId
      },
      run: () => this.parkManagedWorkspace(args, parsed.repoId)
    })
  }

  private async parkManagedWorkspace(
    args: WorktreeRecycleRequest,
    repoId: string
  ): Promise<WorktreeRecycleResult> {
    const { repo, options, store, directory, available } = this.recycleProject(repoId)
    if (!available || !directory || !store.flushPendingOrThrowAsync || !this.workspaceLifecycle) {
      throw new Error('This execution host does not offer workspace recycling.')
    }
    const flush = store.flushPendingOrThrowAsync.bind(store)
    await recoverRecycleTransactions(directory, recycleInstanceReader(store))
    assertRecycleInstance(store, args.worktreeId, LOCAL_EXECUTION_HOST_ID, args.expectedInstanceId)
    const target = await this.resolveWorktreeRemovalTarget(
      `id:${args.worktreeId}`,
      LOCAL_EXECUTION_HOST_ID
    )
    const initialMeta = readWorktreeMetaForHost(store, target.id, LOCAL_EXECUTION_HOST_ID)
    const identity = worktreeHostIdentity(store, target.id, LOCAL_EXECUTION_HOST_ID)
    const authorize = async () => {
      assertNoRecycleScopedWorkspaceAction(target.id, target.path)
      const currentProject = this.recycleProject(repoId)
      if (
        !currentProject.available ||
        JSON.stringify(currentProject.repo.worktreeRecycle) !==
          JSON.stringify(repo.worktreeRecycle) ||
        currentProject.repo.worktreeRecycleApprovedRuleHash !== repo.worktreeRecycleApprovedRuleHash
      ) {
        throw new Error('Recycle settings changed. Retry with the current settings.')
      }
      const meta = readWorktreeMetaForHost(store, target.id, LOCAL_EXECUTION_HOST_ID)
      if (
        meta?.instanceId !== args.expectedInstanceId ||
        !meta.orcaCreatedAt ||
        !meta.orcaCreationSource ||
        meta.archivedCheckout ||
        meta.isArchived ||
        meta.sparseDirectories?.length
      ) {
        throw new Error('Only an active, Orca-created full checkout can be recycled.')
      }
      if (
        store
          .listAutomations?.()
          .some(
            (automation) =>
              automation.enabled &&
              automation.workspaceMode === 'existing' &&
              automation.workspaceId &&
              worktreeIdsEqual(automation.workspaceId, target.id)
          )
      ) {
        throw new Error('An enabled automation still uses this workspace.')
      }
      assertNoPendingWorktreeRemovalConflict(repo.path, { worktreePath: target.path })
      const terminals = await this.listTerminals(`id:${target.id}`, 1, {
        requireFreshPtyLiveness: true
      })
      if (
        terminals.totalCount ||
        listStructuredSessionsForWorktree(target.id, {}).live.length > 0
      ) {
        throw new Error('Sleep this workspace before recycling. It still has running sessions.')
      }
      await assertHostRecyclePathUnused(target.path)
      assertNoRecycleScopedWorkspaceAction(target.id, target.path)
    }
    return withProjectWorktreeCreate(repo, async () => {
      await authorize()
      const root = await computeWorkspaceRootAsync(
        repo.path,
        getWorktreePathSettings(repo, store.getSettings(), getWorktreeMirrorDistro(store, repo))
      )
      const baseRef =
        repo.worktreeBaseRef ||
        (await readDefaultBaseRefWithLocalGit({ cwd: repo.path, ...options }))
      if (!baseRef) {
        throw new Error('Set a project base ref before recycling workspaces.')
      }
      try {
        const result = await parkWorkspaceForRecycle({
          directory,
          scope: { repoId, repoPath: repo.path, root },
          repo,
          path: target.path,
          baseRef,
          instanceId: args.expectedInstanceId,
          checkoutProof: initialMeta?.recycleCheckoutProof,
          orcaCreatedAt: initialMeta?.orcaCreatedAt,
          approvedRuleHash: args.approvedRuleHash,
          authorize,
          quiesce: async () => {
            const gate = await this.acquireFileWatcherRemoval(target.path)
            try {
              await this.stopPtysForDestructiveWorktreeRemoval(target.id)
              return gate
            } catch (error) {
              await gate.finish(false)
              throw error
            }
          },
          retire: async () => {
            await this.purgeRemovedWorktree(store, target.id, repoId, LOCAL_EXECUTION_HOST_ID)
            await flush()
          }
        })
        this.emitWorktreeLifecycle({
          kind: 'removed',
          worktreeId: target.id,
          path: target.path,
          ...identity
        })
        return { worktreeId: target.id, ...result }
      } finally {
        this.publishWorktreeRemovalChange(repoId)
      }
    })
  }

  async evictWorktreeRecyclePool(args: {
    repoId: string
    selected: WorktreePoolSelection[]
    preview: string
  }) {
    const { repo, store, directory, available } = this.recycleProject(args.repoId)
    if (!available || !directory) {
      throw new Error('This execution host does not offer workspace recycling.')
    }
    await recoverRecycleTransactions(directory, recycleInstanceReader(store))
    return withProjectWorktreeCreate(repo, () =>
      evictPoolDirectories({
        directory,
        getRepo: () => this.recycleProject(args.repoId).repo,
        selected: args.selected,
        preview: args.preview,
        assertUnused: assertHostRecyclePathUnused
      })
    )
  }

  async reconcileWorktreeRecyclePool(repoId: string, selection: WorktreePoolSelection) {
    const { repo, store, directory, available } = this.recycleProject(repoId)
    if (!available || !directory) {
      throw new Error('This execution host does not offer workspace recycling.')
    }
    await recoverRecycleTransactions(directory, recycleInstanceReader(store))
    await withProjectWorktreeCreate(repo, () =>
      reconcilePendingRecycleEntry({
        directory,
        repoId,
        repoPath: repo.path,
        selection,
        readInstance: recycleInstanceReader(store),
        assertUnused: assertHostRecyclePathUnused
      })
    )
    this.publishWorktreeRemovalChange(repoId)
    return this.getWorktreeRecyclePool(repoId)
  }
}
