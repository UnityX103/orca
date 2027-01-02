import { randomBytes } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import {
  worktreeRecycleSettings,
  type WorktreePoolSelection,
  type WorktreePoolStatus,
  type WorktreeRecycleResult
} from '../../../../shared/worktree/recycle/worktree-recycle-types'
import type {
  BindExternalPoolRequest,
  BindExternalPoolResult
} from '../../../../shared/worktree/recycle/worktree-prepare-eject-types'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import { hasDualTierRecycleConfig } from '../../../workspaces/creation/worktree-pool-placement'
import { getWorktreeMirrorDistro } from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  computeWorkspaceRootAsync,
  getWorktreePathSettings
} from '../../../workspaces/paths/worktree-logic'
import { getRemovableVolumeAdmissionGate } from '../../../workspaces/recycle/removable-pool-admission'
import {
  evictExternalRecycledWorktrees,
  parkExternalWorkspaceForRecycle
} from '../../../workspaces/recycle/removable-pool-eviction'
import {
  bindRemovablePoolRoot,
  generateRemovablePoolOwnerToken,
  readRemovablePoolRootMarker
} from '../../../workspaces/recycle/removable-pool-marker'
import {
  getRemovablePoolRuntimeState,
  setRemovablePoolRuntimeState
} from '../../../workspaces/recycle/removable-pool-runtime-state'
import { getExternalRecycleEntry } from '../../../workspaces/recycle/worktree-recycle-external-journal'
import {
  evictRecycledWorktrees as evictLocalPoolDirectories,
  recycleEvictionPreview
} from '../../../workspaces/recycle/worktree-recycle-eviction'
import { assertHostRecyclePathUnused } from '../../../workspaces/recycle/worktree-recycle-occupancy'
import { recyclePoolStatus } from '../../../workspaces/recycle/worktree-recycle-pool'
import { resolveRecycleRule } from '../../../workspaces/recycle/worktree-recycle-rule'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { findNativeRecycleRepo, setWorktreeRecycleSettings } from './runtime-recycle-configuration'

export async function tryParkExternalManagedWorkspace(args: {
  directory: string
  repoId: string
  repo: Repo
  targetId: string
  targetPath: string
  initialMeta: Pick<WorktreeMeta, 'externalRecycleBinding'> | undefined
  baseRef: string
  onEnterJournal: () => void
  assertUnused: (checkoutPath: string) => Promise<void>
  quiesce: () => Promise<{ finish: (removed: boolean) => Promise<void> }>
  retire: () => Promise<void>
}): Promise<WorktreeRecycleResult | null> {
  const externalEntry = getExternalRecycleEntry(args.directory, args.repoId, args.targetPath)
  const matchesExternalOwnership = Boolean(
    externalEntry &&
    externalEntry.phase === 'active' &&
    (args.initialMeta?.externalRecycleBinding?.poolId === externalEntry.scope.poolId ||
      areWorktreePathsEqual(externalEntry.checkout.path, args.targetPath) ||
      areWorktreePathsEqual(externalEntry.checkout.physicalPath, args.targetPath))
  )
  if (!matchesExternalOwnership || !externalEntry) {
    return null
  }
  const runtimeState = getRemovablePoolRuntimeState(args.repoId, externalEntry.scope.poolId)
  if (runtimeState && runtimeState.state !== 'online') {
    throw new Error(
      `External APFS pool "${externalEntry.scope.poolId}" is ${runtimeState.state}; cannot recycle.`
    )
  }
  const ownerToken =
    runtimeState?.ownerToken ??
    (await readRemovablePoolRootMarker(externalEntry.scope.root))?.ownerToken
  if (!ownerToken) {
    throw new Error(
      `Cannot verify removable pool root ownership for "${externalEntry.scope.poolId}".`
    )
  }
  const rule = await resolveRecycleRule(args.repo)
  const keep = rule?.source === 'paths' ? rule.paths.keep : []
  args.onEnterJournal()
  const parked = await parkExternalWorkspaceForRecycle({
    directory: args.directory,
    repo: args.repo,
    entry: externalEntry,
    baseRef: args.baseRef,
    mountEpoch: runtimeState?.mountEpoch ?? 1,
    ownerToken,
    keep,
    declared: rule?.source === 'paths',
    assertUnused: args.assertUnused,
    quiesce: args.quiesce,
    retire: args.retire,
    autoTrimExcess: hasDualTierRecycleConfig(args.repo)
  })
  return { worktreeId: args.targetId, clean: parked.clean, pool: parked.pool }
}

export async function trimLocalPoolAfterDualTierPark(args: {
  directory: string
  repo: Repo
  getRepo: () => Repo
  assertAvailable: () => void
}): Promise<void> {
  if (!hasDualTierRecycleConfig(args.repo)) {
    return
  }
  const localStatus = recyclePoolStatus(args.directory, args.repo)
  if (!localStatus.enabled || localStatus.excess === 0 || localStatus.suggested.length === 0) {
    return
  }
  await evictLocalPoolDirectories({
    directory: args.directory,
    getRepo: args.getRepo,
    assertAvailable: args.assertAvailable,
    selected: localStatus.suggested,
    preview: recycleEvictionPreview(localStatus),
    assertUnused: assertHostRecyclePathUnused
  }).catch((error: unknown) => {
    console.warn('[worktree-recycle] Post-park same-pool local trim skipped', error)
  })
}

export async function tryEvictExternalManagedPool(args: {
  directory: string
  repoId: string
  repo: Repo
  selected: WorktreePoolSelection[]
  preview: string
  getRepo: () => Repo
  assertAvailable: () => void
}): Promise<{ pool: WorktreePoolStatus; failures: { path: string; reason: string }[] } | null> {
  const requestedExternalPoolKey = args.selected.find((pick) =>
    pick.poolKey?.startsWith('external:')
  )?.poolKey
  if (!requestedExternalPoolKey) {
    return null
  }
  const ext = args.repo.worktreeRecycle?.externalPool
  if (!ext || `external:${ext.poolId}` !== requestedExternalPoolKey) {
    throw new Error('Selected external pool does not match repository configuration.')
  }
  const runtimeState = getRemovablePoolRuntimeState(args.repoId, ext.poolId)
  const ownerToken =
    runtimeState?.ownerToken ?? (await readRemovablePoolRootMarker(ext.rootPath))?.ownerToken
  if (!ownerToken) {
    throw new Error(`Cannot verify removable pool root ownership for "${ext.poolId}".`)
  }
  const result = await evictExternalRecycledWorktrees({
    directory: args.directory,
    getRepo: args.getRepo,
    assertAvailable: args.assertAvailable,
    mountEpoch: runtimeState?.mountEpoch ?? 1,
    ownerToken,
    selected: args.selected,
    preview: args.preview,
    assertUnused: assertHostRecyclePathUnused
  })
  return { pool: result.pool, failures: result.failures }
}

/**
 * Host-side binding of an empty directory on an online macOS APFS external volume to a repo.
 */
export async function bindExternalPoolForRepo(
  store: RuntimeStore,
  request: BindExternalPoolRequest
): Promise<BindExternalPoolResult> {
  const repo = findNativeRecycleRepo(store, request.repoId)
  if (!repo) {
    throw new Error('The project must be registered on this execution host.')
  }
  const commonDirRaw = (
    await gitExecFileAsync(['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd: repo.path,
      timeout: 10_000
    })
  ).stdout.trim()
  const commonDirPath = await realpath(commonDirRaw)
  const commonStat = await lstat(commonDirPath, { bigint: true })
  const commonDirIdentity = `${commonStat.ino.toString()}:${commonStat.birthtimeNs.toString()}`
  const localFallbackRoot = await computeWorkspaceRootAsync(
    repo.path,
    getWorktreePathSettings(repo, store.getSettings(), getWorktreeMirrorDistro(store, repo))
  )
  const existingBoundRoots = store
    .getRepos()
    .map((candidate) => candidate.worktreeRecycle?.externalPool?.rootPath)
    .filter((value): value is string => Boolean(value))
  const poolId = request.poolId?.trim() || `apfs-${randomBytes(4).toString('hex')}`
  const ownerToken = generateRemovablePoolOwnerToken()

  const bound = await bindRemovablePoolRoot({
    poolId,
    repoId: repo.id,
    repoPath: repo.path,
    commonDirPath,
    commonDirIdentity,
    localFallbackRoot,
    mountPath: request.mountPath,
    rootPath: request.rootPath,
    ownerToken,
    idleLimit: request.idleLimit,
    cleanupOrder: request.cleanupOrder,
    existingBoundRoots
  })

  const currentSettings = worktreeRecycleSettings(repo.worktreeRecycle)
  await setWorktreeRecycleSettings(
    store,
    repo.id,
    {
      ...currentSettings,
      enabled: true,
      idleLimit: currentSettings.idleLimit > 0 ? currentSettings.idleLimit : 2,
      externalPool: bound.settings
    },
    {
      externalPoolHostContext: {
        platform: process.platform,
        commonDirPath,
        localFallbackRoot
      }
    }
  )

  const gate = getRemovableVolumeAdmissionGate(bound.settings.volumeUuid)
  const epoch = gate.openAdmission()
  setRemovablePoolRuntimeState({
    repoId: repo.id,
    repoPath: repo.path,
    poolId: bound.settings.poolId,
    volumeUuid: bound.settings.volumeUuid,
    mountPath: bound.settings.mountPath,
    rootPath: bound.settings.rootPath,
    state: 'online',
    mountEpoch: epoch,
    ownerToken
  })

  return {
    repoId: repo.id,
    poolId: bound.settings.poolId,
    volumeUuid: bound.settings.volumeUuid,
    mountPath: bound.settings.mountPath,
    rootPath: bound.settings.rootPath,
    idleLimit: bound.settings.idleLimit,
    cleanupOrder: bound.settings.cleanupOrder,
    state: 'online'
  }
}
