import type { Repo } from '../../../../shared/repository/repo-types'
import {
  readDefaultBaseRefWithLocalGit,
  type LocalDefaultBaseRefGitOptions,
  type LocalGitExecOptions
} from '../../../git/refs/resolution/repo-default-base-ref'
import {
  hasLocalWorktreeBaseRef,
  isTrackingCandidateFallbackUsable
} from '../../../git/worktrees/creation/worktree-base-ref-probe'
import { resolveWorktreeCreateBase } from '../../../workspaces/creation/worktree-create-base'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RemoteTrackingBase } from '../../repositories/runtime-remote-fetch-controller'
import { resolveProjectPrimaryMembersForWorktree } from '../task-folder/project-worktree-companion-members'
import { qualifyRefWithRemote } from '../task-folder/task-folder-git'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'

export async function resolveRuntimeLocalWorktreeBaseBranch(args: {
  request: Pick<RuntimeManagedWorktreeCreateArgs, 'baseBranch' | 'memberBaseBranches'>
  repo: Repo
  store: RuntimeStore
  gitExecOptions: LocalDefaultBaseRefGitOptions
  worktreeGitOptions: LocalGitExecOptions
  resolveRemoteTrackingBase: (
    path: string,
    base: string,
    options?: LocalGitExecOptions
  ) => Promise<RemoteTrackingBase | null>
  hasRemoteTrackingRef: (
    path: string,
    base: RemoteTrackingBase,
    options?: LocalGitExecOptions
  ) => Promise<boolean>
}): Promise<{
  baseBranch: string | null
  reusedTrackingBase: RemoteTrackingBase | undefined
}> {
  const { request, repo, store, gitExecOptions, worktreeGitOptions } = args
  const anchorMemberPlan = resolveProjectPrimaryMembersForWorktree(store, repo)
  const anchorOverrideBase = anchorMemberPlan
    ? qualifyRefWithRemote(
        request.memberBaseBranches?.[anchorMemberPlan.anchor.memberId],
        anchorMemberPlan.anchor.defaultRemote
      )
    : undefined
  const anchorDefaultBase = anchorMemberPlan
    ? qualifyRefWithRemote(
        anchorMemberPlan.anchor.defaultBaseBranch,
        anchorMemberPlan.anchor.defaultRemote
      )
    : undefined
  const resolvedTrackingBaseProbes = new Map<string, RemoteTrackingBase>()
  const baseBranch = await resolveWorktreeCreateBase({
    requestedBaseBranch: anchorOverrideBase ?? request.baseBranch,
    repoWorktreeBaseRef: anchorDefaultBase ?? repo.worktreeBaseRef,
    resolveDefaultBaseRef: () => readDefaultBaseRefWithLocalGit(gitExecOptions),
    explicitBaseHint: 'pass an explicit --base-branch',
    isBaseUsable: async (candidate) => {
      const remoteBase = await args.resolveRemoteTrackingBase(
        repo.path,
        candidate,
        worktreeGitOptions
      )
      if (remoteBase) {
        if (await args.hasRemoteTrackingRef(repo.path, remoteBase, worktreeGitOptions)) {
          // Only cache positive tracking hits so transient misses never suppress a refresh.
          resolvedTrackingBaseProbes.set(candidate, remoteBase)
          return true
        }
        return isTrackingCandidateFallbackUsable(
          repo.path,
          candidate,
          remoteBase.ref,
          worktreeGitOptions
        )
      }
      return hasLocalWorktreeBaseRef(repo.path, candidate, worktreeGitOptions)
    }
  })
  return {
    baseBranch,
    reusedTrackingBase: baseBranch ? resolvedTrackingBaseProbes.get(baseBranch) : undefined
  }
}
