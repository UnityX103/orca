import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import type {
  WorktreeRecycleRequest,
  WorktreeRecycleResult,
  WorktreeRecycleSettings,
  WorktreePoolSelection
} from '../../../../shared/worktree/recycle/worktree-recycle-types'
import type {
  BindExternalPoolRequest,
  BindExternalPoolResult,
  PrepareEjectRequest,
  PrepareEjectResult
} from '../../../../shared/worktree/recycle/worktree-prepare-eject-types'
import type { RuntimeParts } from '../../parts/runtime-part-list'
import { recycleRequestInstance } from '../../../workspaces/recycle/worktree-recycle-host'
import { withRecycleScopedWorkspaceAction } from '../../../workspaces/recycle/worktree-recycle-action-fence'
import {
  runWorkspaceLifecycleCommand,
  workspaceLifecycleKey
} from '../lifecycle/workspace-lifecycle-commands'
import { getWorktreeMirrorDistro } from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  computeWorkspaceRootAsync,
  getWorktreePathSettings
} from '../../../workspaces/paths/worktree-logic'
import { readDefaultBaseRefWithLocalGit } from '../../../git/refs/resolution/repo-default-base-ref'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import { worktreeHostIdentity } from '../../../persistence/worktree-meta-host-identity'
import { withProjectWorktreeCreate } from '../../../workspaces/creation/worktree-create-in-flight'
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
  assertHostRecycleMountBoundary,
  assertHostRecyclePathUnused
} from '../../../workspaces/recycle/worktree-recycle-occupancy'
import { parkWorkspaceForRecycle } from '../../../workspaces/recycle/worktree-recycle-pool'
import { resolveRecycleRule } from '../../../workspaces/recycle/worktree-recycle-rule'
import {
  authorizeManagedWorktreeRecycleBase,
  createManagedWorktreeRecycleOccupancyGuards
} from './runtime-recycle-authorization'
import {
  reconcilePendingRecycleEntry,
  recoverRecycleTransactions
} from '../../../workspaces/recycle/worktree-recycle-recovery'
import { evictRecycledWorktrees as evictPoolDirectories } from '../../../workspaces/recycle/worktree-recycle-eviction'
import {
  bindExternalPoolForRepo,
  trimLocalPoolAfterDualTierPark,
  tryEvictExternalManagedPool,
  tryParkExternalManagedWorkspace
} from './runtime-external-recycle'
import { applyPrepareEject, cancelPrepareEject, previewPrepareEject } from './runtime-prepare-eject'

export abstract class RuntimeWorkspaceRecycle {
  abstract readonly parts: RuntimeParts

  listResolvedWorktreesForAdmission() {
    return this.parts.catalog.listResolvedWorktrees()
  }

  assertWorkspaceLocatorInstance(
    worktreeId: string,
    expectedInstanceId: string | undefined,
    hostId?: string
  ): void {
    if (this.parts.host.store) {
      assertRecycleInstance(this.parts.host.store, worktreeId, hostId, expectedInstanceId)
    }
  }

  async assertTerminalWorkspaceInstance(
    selector: string | undefined,
    expectedInstanceId: string | undefined
  ): Promise<void> {
    if (selector && this.parts.host.store?.getProfileStorageDirectory) {
      const worktree = await this.parts.catalog.resolveWorkspaceSelector(selector)
      assertRecycleInstance(
        this.parts.host.store,
        worktree.id,
        worktree.hostId,
        recycleRequestInstance(selector, worktree, expectedInstanceId)
      )
    }
  }

  async runWorkspaceInstanceAction<T>(
    selector: string | undefined,
    expectedInstanceId: string | undefined,
    action: () => Promise<T>
  ): Promise<T> {
    if (!selector || !this.parts.host.store?.getProfileStorageDirectory) {
      return action()
    }
    const worktree = await this.parts.catalog.resolveWorkspaceSelector(selector)
    return withRecycleScopedWorkspaceAction(
      this.parts.host.store,
      worktree,
      selector,
      expectedInstanceId,
      action
    )
  }

  async runFileWorkspaceInstanceAction<T>(
    selector: string,
    expectedInstanceId: string | undefined,
    action: () => Promise<T>
  ): Promise<T> {
    const store = this.parts.host.requireStore()
    if (!store.getProfileStorageDirectory) {
      return action()
    }
    const { worktree, executionHostId } =
      await this.parts.commands.resolveRuntimeFileTarget(selector)
    return withRecycleScopedWorkspaceAction(
      store,
      { ...worktree, hostId: executionHostId },
      selector,
      expectedInstanceId,
      action
    )
  }

  notifyPromptStashChanged(workspaceId?: string): void {
    this.parts.window.notifier?.promptStashChanged?.(workspaceId)
    this.parts.events.emitClientEvent({
      type: 'promptStashChanged',
      ...(workspaceId ? { workspaceId } : {})
    })
  }

  getNativeWorktreeRecycleStatus() {
    return getNativeWorktreeRecycleStatus(this.parts.host.requireStore())
  }

  setNativeWorktreeRecycleEnabled(enabled: boolean) {
    return setNativeWorktreeRecycleEnabled(this.parts.host.requireStore(), enabled)
  }

  getWorktreeRecycleAvailability(repoId: string) {
    return getWorktreeRecycleAvailability(this.parts.host.requireStore(), repoId)
  }

  getWorktreeRecyclePool(repoId: string, estimate?: WorktreePoolSelection[]) {
    return getWorktreeRecyclePool(this.parts.host.requireStore(), repoId, estimate)
  }

  async setWorktreeRecycleSettings(repoId: string, updates: WorktreeRecycleSettings) {
    await setWorktreeRecycleSettings(this.parts.host.requireStore(), repoId, updates)
    this.parts.events.workspaceChanges.notifyReposChanged()
    return this.getWorktreeRecyclePool(repoId)
  }

  async getWorktreeRecycleRule(repoId: string) {
    const { repo, available } = recycleProject(this.parts.host.requireStore(), repoId)
    return available ? resolveRecycleRule(repo) : null
  }

  async approveWorktreeRecycleRule(repoId: string, approvedRuleHash: string): Promise<void> {
    await approveWorktreeRecycleRule(this.parts.host.requireStore(), repoId, approvedRuleHash)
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
    return runWorkspaceLifecycleCommand(this.parts.workspaces.workspaceLifecycle, key, {
      kind: 'delete',
      delete: {
        // Termination-approved retries carry a one-time token and must never coalesce with another call.
        key: args.terminateOccupancyApproval
          ? null
          : `recycle:${args.expectedInstanceId}:${args.approvedRuleHash ?? ''}:${args.expectedRuleHash ?? ''}`,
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
    } = recycleProject(this.parts.host.requireStore(), repoId)
    if (
      !available ||
      !directory ||
      !store.flushPendingOrThrowAsync ||
      !this.parts.workspaces.workspaceLifecycle
    ) {
      throw new Error('This execution host does not offer workspace recycling.')
    }
    const repo = { ...currentRepo }
    const flush = store.flushPendingOrThrowAsync.bind(store)
    await recoverRecycleTransactions(directory, recycleInstanceReader(store))
    assertRecycleInstance(store, args.worktreeId, LOCAL_EXECUTION_HOST_ID, args.expectedInstanceId)
    const target = await this.parts.workspaces.resolveWorktreeRemovalTarget(
      `id:${args.worktreeId}`,
      LOCAL_EXECUTION_HOST_ID
    )
    const initialMeta = readWorktreeMetaForHost(store, target.id, LOCAL_EXECUTION_HOST_ID)
    const identity = worktreeHostIdentity(store, target.id, LOCAL_EXECUTION_HOST_ID)
    const authorizeBase = () =>
      authorizeManagedWorktreeRecycleBase({
        getStore: () => this.parts.host.requireStore(),
        repoId,
        repo,
        directory,
        target,
        request: args,
        hasLiveTerminals: async () =>
          Boolean(
            (
              await this.parts.queries.listTerminals(`id:${target.id}`, 1, {
                requireFreshPtyLiveness: true
              })
            ).totalCount
          )
      })
    const { authorizeOccupancy, terminateApprovedOccupancy } =
      createManagedWorktreeRecycleOccupancyGuards({ target, request: args })
    return withProjectWorktreeCreate(repo, async () => {
      await authorizeBase()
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
      let enteredJournal = false
      const assertUnused = async (checkoutPath: string) => {
        assertNoRecycleScopedWorkspaceAction(target.id, checkoutPath)
        await assertHostRecyclePathUnused(checkoutPath)
      }
      const quiesce = async () => {
        const gate = await this.parts.commands.acquireFileWatcherRemoval(target.path)
        try {
          await this.parts.stops.removalPtys.stop(target.id)
          return gate
        } catch (error) {
          await gate.finish(false)
          throw error
        }
      }
      const retire = async () => {
        await this.parts.workspaceRemoval.purgeRemovedWorktree(
          store,
          target.id,
          repoId,
          LOCAL_EXECUTION_HOST_ID
        )
        await flush()
      }
      try {
        const externalResult = await tryParkExternalManagedWorkspace({
          directory,
          repoId,
          repo,
          targetId: target.id,
          targetPath: target.path,
          initialMeta,
          baseRef,
          onEnterJournal: () => {
            enteredJournal = true
          },
          assertUnused,
          quiesce,
          retire
        })
        if (externalResult) {
          this.parts.events.emitWorktreeLifecycle({
            kind: 'removed',
            worktreeId: target.id,
            path: target.path,
            ...identity
          })
          return externalResult
        }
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
          authorize: authorizeBase,
          authorizeBase,
          assertUnused,
          assertMountBoundary: (checkout) => assertHostRecycleMountBoundary(checkout.path),
          authorizeOccupancy,
          terminateApprovedOccupancy,
          onEnterJournal: () => {
            enteredJournal = true
          },
          isReservedPath: (candidatePath, aliasPath) =>
            isWorktreePathReserved(store, repo, candidatePath) ||
            Boolean(aliasPath && isWorktreePathReserved(store, repo, aliasPath)),
          hasActiveMetaAtPath: (candidatePath, aliasPath) =>
            hasLocalWorktreeMetaAtPathAsync(store, candidatePath, aliasPath),
          quiesce,
          retire
        })
        await trimLocalPoolAfterDualTierPark({
          directory,
          repo,
          getRepo: () => recycleProject(this.parts.host.requireStore(), repoId).repo,
          assertAvailable: () => {
            const live = recycleProject(this.parts.host.requireStore(), repoId)
            if (!live.available) {
              throw new Error('Recycle became unavailable before post-park trim.')
            }
          }
        })
        this.parts.events.emitWorktreeLifecycle({
          kind: 'removed',
          worktreeId: target.id,
          path: target.path,
          ...identity
        })
        return { worktreeId: target.id, ...result }
      } finally {
        if (enteredJournal) {
          this.parts.workspaceRemoval.publishWorktreeRemovalChange(repoId)
        }
      }
    })
  }

  async evictWorktreeRecyclePool(args: {
    repoId: string
    selected: WorktreePoolSelection[]
    preview: string
  }) {
    const { repo, store, directory, available } = recycleProject(
      this.parts.host.requireStore(),
      args.repoId
    )
    if (!available || !directory) {
      throw new Error('This execution host does not offer workspace recycling.')
    }
    const repoPath = repo.path
    const savedSettings = repo.worktreeRecycle
    const getRepo = () => recycleProject(this.parts.host.requireStore(), args.repoId).repo
    const assertAvailable = () => {
      const current = recycleProject(this.parts.host.requireStore(), args.repoId)
      if (
        !current.available ||
        current.directory !== directory ||
        current.repo.path !== repoPath ||
        current.repo.worktreeRecycle !== savedSettings
      ) {
        throw new Error('Recycle settings changed. Refresh the cleanup selection.')
      }
    }
    const externalEviction = await withProjectWorktreeCreate(repo, () =>
      tryEvictExternalManagedPool({
        directory,
        repoId: args.repoId,
        repo,
        selected: args.selected,
        preview: args.preview,
        getRepo,
        assertAvailable
      })
    )
    if (externalEviction) {
      return externalEviction
    }
    await recoverRecycleTransactions(directory, recycleInstanceReader(store))
    return withProjectWorktreeCreate(repo, () =>
      evictPoolDirectories({
        directory,
        getRepo,
        assertAvailable,
        selected: args.selected,
        preview: args.preview,
        assertUnused: assertHostRecyclePathUnused
      })
    )
  }

  async reconcileWorktreeRecyclePool(repoId: string, selection: WorktreePoolSelection) {
    const { repo, store, directory, available } = recycleProject(
      this.parts.host.requireStore(),
      repoId
    )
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
    this.parts.workspaceRemoval.publishWorktreeRemovalChange(repoId)
    return this.getWorktreeRecyclePool(repoId)
  }

  async bindExternalRecyclePool(request: BindExternalPoolRequest): Promise<BindExternalPoolResult> {
    const result = await bindExternalPoolForRepo(this.parts.host.requireStore(), request)
    this.parts.events.workspaceChanges.notifyReposChanged()
    return result
  }

  async prepareEjectExternalPool(
    request: PrepareEjectRequest,
    subject = 'local-owner'
  ): Promise<PrepareEjectResult> {
    const store = this.parts.host.requireStore()
    const deps = {
      store,
      releaseVolumeHandles: async (_mountPath: string, worktreePaths: readonly string[]) => {
        for (const wtPath of worktreePaths) {
          const gate = await this.parts.commands.acquireFileWatcherRemoval(wtPath).catch(() => null)
          await gate?.finish(false)
        }
      },
      recycleWorkspace: async (args: {
        repoId: string
        worktreeId: string
        instanceId: string
        approvedRuleHash?: string
        expectedRuleHash: string
      }) => {
        await this.recycleManagedWorktree({
          worktreeId: args.worktreeId,
          hostId: LOCAL_EXECUTION_HOST_ID,
          expectedInstanceId: args.instanceId,
          approvedRuleHash: args.approvedRuleHash,
          expectedRuleHash: args.expectedRuleHash
        })
      }
    }
    if (request.mode === 'preview') {
      return previewPrepareEject(deps, request, subject)
    }
    if (request.mode === 'cancel') {
      return cancelPrepareEject({}, request, subject)
    }
    const result = await applyPrepareEject(deps, request, subject)
    this.parts.events.workspaceChanges.notifyReposChanged()
    return result
  }
}
