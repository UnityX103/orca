import type { GitPushTarget } from '../../../../../../shared/worktree/types'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { REVIEW_HEAD_FETCH_TIMEOUT_MS } from '../../../../../../shared/worktree/hosted-review/review-head-tracking-ref'
import { reviewStartPointFailure } from '../../../../../../shared/worktree/hosted-review/review-start-point-failure-copy'
import { readCnbPullDetail } from '../../../../../cnb/tasks'
import { resolvePrStartPointUnlessWslStopped } from '../../../../../github/pull-requests/start-points/pr-start-point-wsl-gate'
import { gitExecFileAsync } from '../../../../../git/command-runner/git-exec-file'
import { fetchCompareBaseRefWithLocalFallback } from '../../../../../git/remotes/compare-base-ref-fetch'
import {
  getLocalProjectGitExecOptions,
  getLocalProjectWorktreeGitOptions
} from '../../../../../workspaces/execution-host/project-runtime-git-options'
import { requireRepoLocalGitRoute } from '../../../../../workspaces/execution-host/repo-execution-host'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { resolveCnbRepoSlug } from './cnb-repo-slug'

export type CnbPrBaseResult =
  | { baseBranch: string; compareBaseRef?: string; pushTarget?: GitPushTarget }
  | { error: string }

export async function resolveCnbPullStartPoint(
  runtime: OrcaRuntimeService,
  args: {
    repoSelector: string
    prNumber: number
    headRefName?: string
    baseRefName?: string
    wakeWslDistro?: boolean
  }
): Promise<CnbPrBaseResult> {
  let repo
  try {
    repo = await runtime.showRepo(args.repoSelector)
  } catch {
    return reviewStartPointFailure('repoNotFound')
  }
  if (isFolderRepo(repo)) {
    return reviewStartPointFailure('folderUnsupported')
  }
  requireRepoLocalGitRoute(repo)
  const store = runtime.requireStore()
  const localGitExecOptions = getLocalProjectGitExecOptions(store, repo)
  const localWorktreeGitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  return resolvePrStartPointUnlessWslStopped(
    { path: repo.path, wslDistro: localGitExecOptions.wslDistro },
    { wakeWslDistro: args.wakeWslDistro },
    async () => {
      let sourceBranch = args.headRefName?.trim() ?? ''
      let targetBranch = args.baseRefName?.trim() ?? ''
      if (!sourceBranch) {
        const slug = await resolveCnbRepoSlug(runtime, args.repoSelector, {
          repo,
          localGitExecOptions: localWorktreeGitOptions
        })
        if (!slug) {
          return { error: 'Could not resolve CNB repository from origin remote.' }
        }
        const detail = await readCnbPullDetail(slug, args.prNumber)
        if (!detail.ok) {
          return { error: `Could not read CNB pull request #${args.prNumber} (${detail.reason}).` }
        }
        sourceBranch = detail.detail.headRef.trim()
        targetBranch = detail.detail.baseRef.trim()
        if (!sourceBranch) {
          return { error: `CNB pull request #${args.prNumber} is missing a source branch.` }
        }
      }
      const remote = 'origin'
      const gitExec = (gitArgs: string[]) => gitExecFileAsync(gitArgs, localGitExecOptions)
      const fetchTrackingRef = async (branch: string, ref: string): Promise<void> => {
        await gitExecFileAsync(['fetch', remote, `+refs/heads/${branch}:${ref}`], {
          ...localGitExecOptions,
          timeout: REVIEW_HEAD_FETCH_TIMEOUT_MS
        })
      }
      try {
        await fetchTrackingRef(sourceBranch, `refs/remotes/${remote}/${sourceBranch}`)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return reviewStartPointFailure('fetchFailed', {
          ref: `${remote}/${sourceBranch}`,
          detail: message.split('\n')[0]
        })
      }
      const remoteRef = `${remote}/${sourceBranch}`
      try {
        await gitExec(['rev-parse', '--verify', remoteRef])
      } catch {
        return reviewStartPointFailure('remoteRefMissing', { ref: remoteRef })
      }
      const compareBaseRef = targetBranch ? `refs/remotes/${remote}/${targetBranch}` : undefined
      const compareBaseFetched = await fetchCompareBaseRefWithLocalFallback({
        compareBaseRef,
        fetchCompareBaseRef: (ref) => fetchTrackingRef(targetBranch, ref),
        gitExec,
        logLabel: '[runtime:resolveCnbPullStartPoint]',
        logContext: { remote, targetBranch, prNumber: args.prNumber }
      })
      return {
        baseBranch: remoteRef,
        ...(compareBaseFetched ? { compareBaseRef } : {}),
        pushTarget: { remoteName: remote, branchName: sourceBranch }
      }
    }
  )
}
