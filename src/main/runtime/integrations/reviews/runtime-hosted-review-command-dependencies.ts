import type { Repo } from '../../../../shared/repository/repo-types'
import type { HostPROutcomeRecorder } from '../../../github/pull-requests/refresh/host-pr-cache-backfill'
import type { GitAdmissionTier } from '../../../../shared/rpc-contract/source-control/git-admission-tier-params'
import type { HostedReviewExecutionOptions } from '../../../source-control/hosted-review-git-options'

export type HostedReviewTargetArgs = { repoSelector: string; worktreeSelector?: string }

export type RuntimeHostedReviewCommandsDeps = {
  resolveRepo: (selector: string) => Promise<Repo>
  resolveTarget: (args: HostedReviewTargetArgs) => Promise<{ repo: Repo; repoPath: string }>
  getExecutionOptions: (
    repo: Repo,
    admissionTier?: GitAdmissionTier
  ) => HostedReviewExecutionOptions | undefined
  recordCreated: (repoId: string, number: number, url: string) => void
  recordPROutcome?: HostPROutcomeRecorder
}
