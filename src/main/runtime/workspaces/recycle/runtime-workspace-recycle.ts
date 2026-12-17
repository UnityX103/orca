import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { splitWorktreeId, worktreeIdsEqual } from '../../../../shared/worktree/id'
import type {
  WorktreeRecycleRequest,
  WorktreeRecycleResult,
  WorktreeRecycleSettings,
  WorktreePoolSelection
} from '../../../../shared/worktree/recycle/worktree-recycle-types'
import { RuntimeWorkspaceArchive } from '../archive/runtime-workspace-archive'
import {
  runWorkspaceLifecycleCommand,
  workspaceLifecycleKey
} from '../lifecycle/workspace-lifecycle-commands'
import { getWorktreeMirrorDistro } from '../../../workspaces/execution-host/project-runtime-git-options'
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
  assertRecycleInstance,
  hasLocalWorktreeMetaAtPathAsync,
  recycleInstanceReader
} from '../../../workspaces/recycle/worktree-recycle-host'
import { isWorktreePathReserved } from '../../../workspaces/creation/reserved-worktree-path'
import {
  recycleProject,
  getNativeWorktreeRecycleStatus,
  setNativeWorktreeRecycleEnabled,
  getWorktreeRecycleAvailability,
  getWorktreeRecyclePool,
  setWorktreeRecycleSettings,
  approveWorktreeRecycleRule
} from './runtime-recycle-configuration'
import { assertNoRecycleScopedWorkspaceAction } from '../../../workspaces/recycle/worktree-recycle-action-fence'
import {
  assertHostRecyclePathUnused,
  assertHostRecyclePathUnusedWithGrace
} from '../../../workspaces/recycle/worktree-recycle-occupancy'
import { parkWorkspaceForRecycle } from '../../../workspaces/recycle/worktree-recycle-pool'
import { resolveRecycleRule } from '../../../workspaces/recycle/worktree-recycle-rule'
import {
  reconcilePendingRecycleEntry,
  recoverRecycleTransactions
} from '../../../workspaces/recycle/worktree-recycle-recovery'
import { evictRecycledWorktrees as evictPoolDirectories } from '../../../workspaces/recycle/worktree-recycle-eviction'

export abstract class RuntimeWorkspaceRecycle extends RuntimeWorkspaceArchive {
  getNativeWorktreeRecycleStatus() {
    return getNativeWorktreeRecycleStatus(this.requireStore())
  }

  setNativeWorktreeRecycleEnabled(enabled: boolean) {
    return setNativeWorktreeRecycleEnabled(this.requireStore(), enabled)
  }

  getWorktreeRecycleAvailability(repoId: string) {
    return getWorktreeRecycleAvailability(this.requireStore(), repoId)
  }

  getWorktreeRecyclePool(repoId: string, estimate?: WorktreePoolSelection[]) {
    return getWorktreeRecyclePool(this.requireStore(), repoId, estimate)
  }

  async setWorktreeRecycleSettings(repoId: string, updates: WorktreeRecycleSettings) {
    await setWorktreeRecycleSettings(this.requireStore(), repoId, updates)
    this.notifyReposChanged()
    return this.getWorktreeRecyclePool(repoId)
  }

  async getWorktreeRecycleRule(repoId: string) {
    const { repo, available } = recycleProject(this.requireStore(), repoId)
    return available ? resolveRecycleRule(repo) : null
  }

  async approveWorktreeRecycleRule(repoId: string, approvedRuleHash: string): Promise<void> {
    await approveWorktreeRecycleRule(this.requireStore(), repoId, approvedRuleHash)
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
    if (
      typeof args.expectedRuleHash !== 'string' ||
      !/^[0-9a-f]{64}$/.test(args.expectedRuleHash)
    ) {
      throw new Error('Review the current recycle rule before recycling.')
    }
    const key = workspaceLifecycleKey(LOCAL_EXECUTION_HOST_ID, args.worktreeId)
    return runWorkspaceLifecycleCommand(this.workspaceLifecycle, key, {
      kind: 'delete',
      delete: {
        key: `recycle:${args.expectedInstanceId}:${args.approvedRuleHash ?? ''}:${args.expectedRuleHash ?? ''}`,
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
    const {
      repo: currentRepo,
      options,
      store,
      directory,
      available
    } = recycleProject(this.requireStore(), repoId)
    if (!available || !directory || !store.flushPendingOrThrowAsync || !this.workspaceLifecycle) {
      throw new Error('This execution host does not offer workspace recycling.')
    }
    const repo = { ...currentRepo }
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
      const currentProject = recycleProject(this.requireStore(), repoId)
      if (
        !currentProject.available ||
        currentProject.repo.path !== repo.path ||
        currentProject.directory !== directory ||
        JSON.stringify(currentProject.repo.worktreeRecycle) !==
          JSON.stringify(repo.worktreeRecycle) ||
        currentProject.repo.worktreeRecycleApprovedRuleHash !== repo.worktreeRecycleApprovedRuleHash
      ) {
        throw new Error('Recycle settings changed. Retry with the current settings.')
      }
      const rule = await resolveRecycleRule(currentProject.repo)
      if (rule?.hash !== args.expectedRuleHash) {
        throw new Error('The recycle rule changed. Review it again.')
      }
      const meta = readWorktreeMetaForHost(store, target.id, LOCAL_EXECUTION_HOST_ID)
      if (
        meta?.instanceId !== args.expectedInstanceId ||
        !meta.orcaCreatedAt ||
        !meta.orcaCreationSource ||
        meta.archivedCheckout ||
        meta.isArchived ||
        meta.taskFolderRoot ||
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
      await assertHostRecyclePathUnusedWithGrace(target.path)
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
          expectedRuleHash: args.expectedRuleHash,
          authorize,
          assertUnused: async (checkoutPath) => {
            assertNoRecycleScopedWorkspaceAction(target.id, checkoutPath)
            await assertHostRecyclePathUnused(checkoutPath)
          },
          isReservedPath: (candidatePath, aliasPath) =>
            isWorktreePathReserved(store, repo, candidatePath) ||
            Boolean(aliasPath && isWorktreePathReserved(store, repo, aliasPath)),
          hasActiveMetaAtPath: (candidatePath, aliasPath) =>
            hasLocalWorktreeMetaAtPathAsync(store, candidatePath, aliasPath),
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
    const { repo, store, directory, available } = recycleProject(this.requireStore(), args.repoId)
    if (!available || !directory) {
      throw new Error('This execution host does not offer workspace recycling.')
    }
    const repoPath = repo.path
    const savedSettings = repo.worktreeRecycle
    await recoverRecycleTransactions(directory, recycleInstanceReader(store))
    return withProjectWorktreeCreate(repo, () =>
      evictPoolDirectories({
        directory,
        getRepo: () => recycleProject(this.requireStore(), args.repoId).repo,
        assertAvailable: () => {
          const current = recycleProject(this.requireStore(), args.repoId)
          if (
            !current.available ||
            current.directory !== directory ||
            current.repo.path !== repoPath ||
            current.repo.worktreeRecycle !== savedSettings
          ) {
            throw new Error('Recycle settings changed. Refresh the cleanup selection.')
          }
        },
        selected: args.selected,
        preview: args.preview,
        assertUnused: assertHostRecyclePathUnused
      })
    )
  }

  async reconcileWorktreeRecyclePool(repoId: string, selection: WorktreePoolSelection) {
    const { repo, store, directory, available } = recycleProject(this.requireStore(), repoId)
    if (!available || !directory) {
      throw new Error('This execution host does not offer workspace recycling.')
    }
    const repoPath = repo.path
    await recoverRecycleTransactions(directory, recycleInstanceReader(store))
    await withProjectWorktreeCreate(repo, () => {
      const current = recycleProject(store, repoId)
      if (!current.available || current.directory !== directory || current.repo.path !== repoPath) {
        throw new Error('This execution host does not offer workspace recycling.')
      }
      return reconcilePendingRecycleEntry({
        directory,
        repoId,
        repoPath,
        selection,
        readInstance: recycleInstanceReader(store),
        assertUnused: assertHostRecyclePathUnused
      })
    })
    this.publishWorktreeRemovalChange(repoId)
    return this.getWorktreeRecyclePool(repoId)
  }
}
