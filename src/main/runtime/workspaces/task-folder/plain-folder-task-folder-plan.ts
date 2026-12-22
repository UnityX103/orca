import fs from 'node:fs/promises'
import path from 'node:path'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  computeWorkspaceRoot,
  getWorktreePathSettings
} from '../../../ipc/worktrees/paths/worktree-logic'
import {
  finishWorktreeBranchSegment,
  finishWorktreeNameSegment,
  sanitizeEnglishWorktreeBranchSegments
} from '../../../ipc/worktrees/paths/worktree-name-sanitization'
import { containsNonAscii } from '../../../../shared/worktree/naming/english-branch-name'
import {
  EMPTY_RETIRED_NAME_REGISTRY,
  mergeRetiredNameRegistries,
  type RetiredNameRegistry
} from '../../../../shared/worktree/naming/retired-name-registry'
import { clampUtf8TextPrefix } from '../../../../shared/text/utf8-byte-limits'
import { pickFallbackEnglishCreatureName } from '../../../workspaces/creation/english-worktree-create-name'
import {
  getRetiredNameRegistryForRepo,
  retireGeneratedWorktreeName
} from '../../../workspaces/removal/retirement/worktree-name-retirement'
import { resolveProjectPrimaryMembersForWorktree } from './project-worktree-companion-members'
import { assertTaskFolderGitMembersShareRootFilesystem } from './task-folder-wsl-member-placement'
import { materializePlainFolderTaskFolder } from './plain-folder-task-folder'
import { cleanupCompanionMembersForWorktree } from './project-worktree-companion-cleanup'

type WorktreePathSettingsInput = Parameters<typeof getWorktreePathSettings>[1] & {
  refreshLocalBaseRefOnWorktreeCreate?: boolean
}

// Why: ext4 caps a folder or ref file name at 255 UTF-8 bytes; this leaves room for a `-N` suffix and Git's `.lock`.
const MAX_TASK_NAME_SEGMENT_BYTES = 240

function clampTaskNameSegment(segment: string): string {
  const prefix = clampUtf8TextPrefix(segment, MAX_TASK_NAME_SEGMENT_BYTES)
  // Why: a cut before a combining mark would keep its base letter without the mark.
  return /^\p{M}/u.test(segment.slice(prefix.length)) ? prefix.replace(/\P{M}\p{M}*$/u, '') : prefix
}

/** Computes a unique TaskFolder root path under the configured workspace root for a plain-folder project. */
export async function resolvePlainFolderTaskRootPath(args: {
  repo: Repo
  settings: WorktreePathSettingsInput
  requestedName?: string
  fallbackId: string
  retiredNameRegistry?: RetiredNameRegistry | null
}): Promise<{ taskRootPath: string; branchName: string; generatedCreatureName?: string }> {
  const pathSettings = getWorktreePathSettings(args.repo, args.settings)
  const workspaceRoot = computeWorkspaceRoot(args.repo.path, pathSettings)
  const shortId = args.fallbackId.replaceAll(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'task'
  const fallbackName = `workspace-${shortId}`
  const requested = args.requestedName ?? ''
  const asciiBranchName = sanitizeEnglishWorktreeBranchSegments(requested, process.platform)
    .split('/')
    .map((segment) => finishWorktreeBranchSegment(clampTaskNameSegment(segment), process.platform))
    .filter(Boolean)
    .join('/')
  await fs.mkdir(workspaceRoot, { recursive: true })
  let generatedCreatureName: string | undefined
  let baseBranchName = asciiBranchName
  if (!baseBranchName && containsNonAscii(requested)) {
    const existingEntries = await fs.readdir(workspaceRoot).catch(() => [])
    generatedCreatureName = pickFallbackEnglishCreatureName(
      existingEntries,
      args.retiredNameRegistry ?? null
    )
    baseBranchName = generatedCreatureName
  }
  if (!baseBranchName) {
    baseBranchName = fallbackName
  }
  // Why: deriving the folder from the branch means two names that share a branch also share a folder,
  // so the EEXIST suffix below keeps the branch unique in every Git member too.
  const baseSegment =
    finishWorktreeNameSegment(
      clampTaskNameSegment(baseBranchName.replaceAll('/', '-').toLowerCase()),
      process.platform
    ) || fallbackName

  let candidate = path.join(workspaceRoot, baseSegment)
  let branchName = baseBranchName
  let suffix = 2
  while (true) {
    try {
      // Exclusive mkdir atomically claims the directory so concurrent creates cannot share a root.
      await fs.mkdir(candidate)
      return {
        taskRootPath: candidate,
        branchName,
        ...(generatedCreatureName ? { generatedCreatureName: path.basename(candidate) } : {})
      }
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'EEXIST' &&
        suffix < 10_000
      ) {
        candidate = path.join(workspaceRoot, `${baseSegment}-${suffix}`)
        branchName = `${baseBranchName}-${suffix}`
        suffix += 1
        continue
      }
      throw error
    }
  }
}

/** Materializes a plain-folder multi-repo TaskFolder when the folder repo belongs to a local multi-repo Project; returns null otherwise. */
export async function maybeMaterializePlainFolderTaskFolder(args: {
  store: Parameters<typeof resolveProjectPrimaryMembersForWorktree>[0] &
    Partial<Parameters<typeof getRetiredNameRegistryForRepo>[0]> &
    Partial<Parameters<typeof retireGeneratedWorktreeName>[0]>
  repo: Repo
  settings: WorktreePathSettingsInput
  requestedName?: string
  baseBranch?: string
  memberBaseBranches?: Record<string, string>
  selectedGitMemberIds?: string[]
  fallbackId: string
}): Promise<{
  taskFolderId: string
  staleBaseWarning?: string
  taskFolderRoot: string
  members: TaskFolderMemberCheckout[]
} | null> {
  if (getRepoExecutionHostId(args.repo) !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const plan = resolveProjectPrimaryMembersForWorktree(args.store, args.repo, args)
  if (!plan) {
    return null
  }
  assertTaskFolderGitMembersShareRootFilesystem(plan, () =>
    computeWorkspaceRoot(args.repo.path, getWorktreePathSettings(args.repo, args.settings))
  )
  const canWriteRetired = Boolean(args.store.addRetiredWorktreeName)
  let retiredNameRegistry: RetiredNameRegistry | null = null
  if (containsNonAscii(args.requestedName ?? '')) {
    // getRetiredNameRegistryForRepo returns empty for folder repos; read the folder repo's own retired table plus any Git members' registries.
    let combined =
      args.store.getRetiredWorktreeNameRegistry?.(args.repo.id) ?? EMPTY_RETIRED_NAME_REGISTRY
    if (
      args.store.getRetiredWorktreeNameRegistry &&
      args.store.mergeRetiredWorktreeNames &&
      args.store.getRepos
    ) {
      const repos = args.store.getRepos()
      const memberRepoIds = new Set(
        [plan.anchor, ...plan.companions]
          .map((member) => member.repoId)
          .filter((id): id is string => Boolean(id && id !== args.repo.id))
      )
      for (const memberRepoId of memberRepoIds) {
        const memberRepo = repos.find((candidate) => candidate.id === memberRepoId)
        if (!memberRepo) {
          continue
        }
        const memberRegistry = await getRetiredNameRegistryForRepo(
          args.store as Parameters<typeof getRetiredNameRegistryForRepo>[0],
          memberRepo,
          repos,
          args.settings
        )
        combined = mergeRetiredNameRegistries(combined, memberRegistry)
      }
    }
    retiredNameRegistry = combined
  }
  const { taskRootPath, branchName, generatedCreatureName } = await resolvePlainFolderTaskRootPath({
    repo: args.repo,
    settings: args.settings,
    requestedName: args.requestedName,
    fallbackId: args.fallbackId,
    retiredNameRegistry
  })
  try {
    return await materializePlainFolderTaskFolder({
      plan,
      taskRootPath,
      branchName,
      baseBranch: args.baseBranch,
      refreshRemoteBase: args.settings.refreshLocalBaseRefOnWorktreeCreate,
      memberBaseBranches: args.memberBaseBranches
    })
  } finally {
    if (generatedCreatureName && canWriteRetired) {
      await retireGeneratedWorktreeName(
        args.store as Parameters<typeof retireGeneratedWorktreeName>[0],
        args.repo,
        args.settings,
        generatedCreatureName
      ).catch(() => undefined)
    }
  }
}

export function taskFolderMetaFields(
  materialized: {
    taskFolderId: string
    taskFolderRoot: string
    members: TaskFolderMemberCheckout[]
  } | null,
  preferredDisplayName?: string
): Partial<{
  taskFolderId: string
  taskFolderRoot: string
  taskFolderMembers: TaskFolderMemberCheckout[]
  displayName: string
}> {
  const displayName =
    preferredDisplayName || (materialized ? path.basename(materialized.taskFolderRoot) : '')
  return {
    ...(preferredDisplayName !== undefined ? { displayName } : {}),
    ...(materialized
      ? {
          taskFolderId: materialized.taskFolderId,
          taskFolderRoot: materialized.taskFolderRoot,
          taskFolderMembers: materialized.members
        }
      : {})
  }
}

/** Runs `persist` and rolls back a materialized plain-folder TaskFolder if persistence throws. */
export async function persistWithTaskFolderRollback<T>(
  materialized: { taskFolderRoot: string; members: TaskFolderMemberCheckout[] } | null,
  persist: () => T
): Promise<T> {
  try {
    return persist()
  } catch (error) {
    if (materialized) {
      await cleanupCompanionMembersForWorktree({
        taskFolderRoot: materialized.taskFolderRoot,
        members: materialized.members,
        anchorCheckoutPath: '',
        force: true,
        forceBranchDelete: true,
        deleteBranch: true
      }).catch(() => undefined)
    }
    throw error
  }
}
