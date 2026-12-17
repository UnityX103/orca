import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  worktreeRecycleSettings,
  type WorktreePoolSelection,
  type WorktreeRecycleSettings
} from '../../../../shared/worktree/recycle/worktree-recycle-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  describeRecycleAvailability,
  nativeRecycleHostGate,
  normalizeHostIdleRecycleSlots
} from '../../../workspaces/recycle/worktree-recycle-host'
import { nativeWorktreeRecycleHostStatus } from '../../../workspaces/recycle/worktree-recycle-host-setting'
import {
  resolveRecycleRule,
  validateRecycleSettings
} from '../../../workspaces/recycle/worktree-recycle-rule'
import { recyclePoolStatus } from '../../../workspaces/recycle/worktree-recycle-pool'
import { recycleEvictionPreview } from '../../../workspaces/recycle/worktree-recycle-eviction'

export function getNativeWorktreeRecycleStatus(store: RuntimeStore) {
  const status = nativeWorktreeRecycleHostStatus(store.getSettings())
  return store.getProfileStorageDirectory?.() && store.updateSettingsAndFlush
    ? status
    : { ...status, gate: 'unsupported' as const }
}

export async function setNativeWorktreeRecycleEnabled(store: RuntimeStore, enabled: boolean) {
  if (
    typeof enabled !== 'boolean' ||
    getNativeWorktreeRecycleStatus(store).gate === 'unsupported' ||
    !store.updateSettingsAndFlush
  ) {
    throw new Error('This execution host does not offer workspace recycling.')
  }
  await store.updateSettingsAndFlush(
    { nativeWorktreeRecycleEnabled: enabled },
    { notifyListeners: true }
  )
  return getNativeWorktreeRecycleStatus(store)
}

export function findNativeRecycleRepo(store: RuntimeStore, repoId: string) {
  const rows = store
    .getRepos()
    .filter(
      (repo) => repo.id === repoId && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
    )
  return rows.length === 1 ? rows[0] : undefined
}

export function recycleProject(store: RuntimeStore, repoId: string) {
  const repo = findNativeRecycleRepo(store, repoId)
  if (!repo) {
    throw new Error('The project must be registered on this execution host.')
  }
  const options = getLocalProjectWorktreeGitOptions(store, repo)
  const directory = store.getProfileStorageDirectory?.()
  const hostGate = directory
    ? nativeRecycleHostGate(repo, options, store.getSettings())
    : 'unsupported'
  return { repo, options, store, directory, hostGate, available: hostGate === 'enabled' }
}

export async function getWorktreeRecycleAvailability(store: RuntimeStore, repoId: string) {
  const project = recycleProject(store, repoId)
  const status = describeRecycleAvailability(project)
  if (status.hostGate === 'unsupported') {
    return status
  }
  try {
    const fallback = await resolveRecycleRule(project.repo, false)
    return {
      ...status,
      scriptFallback:
        fallback?.source === 'local' || fallback?.source === 'yaml' ? fallback.source : 'none'
    } as const
  } catch {
    return { ...status, scriptFallback: 'unknown' } as const
  }
}

export async function getWorktreeRecyclePool(
  store: RuntimeStore,
  repoId: string,
  estimate?: WorktreePoolSelection[]
) {
  const directory = store.getProfileStorageDirectory?.()
  const repo = findNativeRecycleRepo(store, repoId)
  const available = Boolean(
    repo &&
    directory &&
    nativeRecycleHostGate(
      repo,
      getLocalProjectWorktreeGitOptions(store, repo),
      store.getSettings()
    ) === 'enabled'
  )
  // Reading Settings must not recover pending transactions on disk.
  if (available && directory) {
    await normalizeHostIdleRecycleSlots(store, repoId).catch((error: unknown) => {
      console.warn('[worktree-recycle] Could not normalize legacy recycle slots', error)
    })
  }
  const pool = recyclePoolStatus(repo ? directory : undefined, repo ?? { id: repoId })
  const preview = recycleEvictionPreview(pool)
  if (available && directory && estimate?.length) {
    const { estimateIdleRecycleSizes } =
      await import('../../../workspaces/recycle/worktree-recycle-size')
    await estimateIdleRecycleSizes(directory, repoId, pool, estimate)
  }
  return { ...pool, available, preview }
}

export async function setWorktreeRecycleSettings(
  store: RuntimeStore,
  repoId: string,
  updates: WorktreeRecycleSettings
) {
  const { available } = recycleProject(store, repoId)
  if (!available || !store.runDurableMutation) {
    throw new Error('This execution host does not offer workspace recycling.')
  }
  validateRecycleSettings(updates)
  const settings = worktreeRecycleSettings(updates)
  const saved = await store.runDurableMutation(() => {
    const repo = findNativeRecycleRepo(store, repoId)
    if (
      !repo ||
      nativeRecycleHostGate(
        repo,
        getLocalProjectWorktreeGitOptions(store, repo),
        store.getSettings()
      ) !== 'enabled'
    ) {
      return { value: false, persist: false }
    }
    const previous = repo.worktreeRecycle
    if (!store.updateRepo(repo, { worktreeRecycle: settings })) {
      return { value: false, persist: false }
    }
    return {
      value: true,
      rollback: () => {
        store.updateRepo(repo, { worktreeRecycle: previous })
      }
    }
  })
  if (!saved) {
    throw new Error('This execution host does not offer workspace recycling.')
  }
}

export async function approveWorktreeRecycleRule(
  store: RuntimeStore,
  repoId: string,
  expectedHash: string
): Promise<void> {
  const project = recycleProject(store, repoId)
  if (!project.available || !store.runDurableMutation) {
    throw new Error('This execution host does not offer workspace recycling.')
  }
  const reviewedRepo = { ...project.repo }
  const rule = await resolveRecycleRule(reviewedRepo)
  if (rule?.source !== 'yaml' || rule.hash !== expectedHash) {
    throw new Error('The shared recycle script changed. Review it again.')
  }
  const approved = await store.runDurableMutation(() => {
    const repo = findNativeRecycleRepo(store, repoId)
    if (
      !repo ||
      repo.path !== reviewedRepo.path ||
      repo.worktreeRecycle !== reviewedRepo.worktreeRecycle ||
      repo.hookSettings?.commandSourcePolicy !== reviewedRepo.hookSettings?.commandSourcePolicy ||
      nativeRecycleHostGate(
        repo,
        getLocalProjectWorktreeGitOptions(store, repo),
        store.getSettings()
      ) !== 'enabled'
    ) {
      return { value: false, persist: false }
    }
    const previous = repo.worktreeRecycleApprovedRuleHash
    if (!store.updateRepo(repo, { worktreeRecycleApprovedRuleHash: rule.hash })) {
      return { value: false, persist: false }
    }
    return {
      value: true,
      rollback: () => {
        store.updateRepo(repo, { worktreeRecycleApprovedRuleHash: previous })
      }
    }
  })
  if (!approved) {
    throw new Error('Recycle settings changed. Review the rule again.')
  }
}
