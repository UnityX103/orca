import type { Repo } from '../../../../shared/repository/repo-types'
import type { HostPROutcomeRecorder } from '../../../github/pull-requests/refresh/host-pr-cache-backfill'
import type { GitAdmissionTier } from '../../../../shared/rpc-contract/source-control/git-admission-tier-params'
import type { HostedReviewExecutionOptions } from '../../../source-control/hosted-review-git-options'
import type { HostedReviewCheckouts } from '../../workspaces/source-control/hosted-review-checkouts'

export type HostedReviewTargetArgs = { repoSelector: string; worktreeSelector?: string }

export type RuntimeHostedReviewCommandsDeps = {
  resolveRepo: (selector: string) => Promise<Repo>
  resolveTarget: HostedReviewCheckouts['targetOf']
  getExecutionOptions: (
    repo: Repo,
    admissionTier?: GitAdmissionTier
  ) => HostedReviewExecutionOptions | undefined
  recordCreated: (repoId: string, number: number, url: string) => void
  recordPROutcome?: HostPROutcomeRecorder
}
