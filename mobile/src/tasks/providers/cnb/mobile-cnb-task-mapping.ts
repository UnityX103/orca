import type {
  CnbCheckState,
  CnbListFilters,
  CnbTaskKind,
  CnbTaskRow
} from '../../../../../src/shared/cnb/cnb-tasks'
import type { ProviderCheckSummary } from '../../../../../src/shared/github/pull-requests/pull-request-types'
import type { Translate } from '../../../i18n/mobile-i18n'
import type { TaskItem } from '../../mobile-tasks-project-workspace-types'
import type { CnbWorkItem, RepoSummary } from '../../mobile-tasks-provider-detail-types'
import type { CnbTaskPreset } from '../../mobile-tasks-view-state-types'

const VALID_ISSUE_PRESETS: readonly CnbTaskPreset[] = ['open', 'mine', 'closed', 'all']
const VALID_PULL_PRESETS: readonly CnbTaskPreset[] = [
  'open',
  'mine',
  'reviewing',
  'merged',
  'closed',
  'all'
]

export function normalizeCnbKind(value: string | undefined | null): CnbTaskKind {
  return value === 'pull-requests' ? 'pull-requests' : 'issues'
}

export function normalizeCnbPreset(
  kind: CnbTaskKind,
  value: string | undefined | null
): CnbTaskPreset {
  const allowed = kind === 'pull-requests' ? VALID_PULL_PRESETS : VALID_ISSUE_PRESETS
  return allowed.find((preset) => preset === value) ?? 'open'
}

export function buildCnbListFilters(args: {
  kind: CnbTaskKind
  preset: CnbTaskPreset
  keyword: string
  viewerUsername?: string | null
}): CnbListFilters {
  const { kind, preset, keyword, viewerUsername } = args
  const trimmedViewer = viewerUsername?.trim() || ''
  const state: CnbListFilters['state'] =
    preset === 'all' ? 'all' : preset === 'closed' || preset === 'merged' ? 'closed' : 'open'
  return {
    state,
    keyword: keyword.trim(),
    authors: kind === 'pull-requests' && preset === 'mine' && trimmedViewer ? [trimmedViewer] : [],
    assignees: kind === 'issues' && preset === 'mine' && trimmedViewer ? [trimmedViewer] : [],
    reviewers:
      kind === 'pull-requests' && preset === 'reviewing' && trimmedViewer ? [trimmedViewer] : [],
    labels: []
  }
}

export function rowMatchesCnbPreset(
  kind: CnbTaskKind,
  preset: CnbTaskPreset,
  row: Pick<CnbTaskRow, 'state'>
): boolean {
  if (kind !== 'pull-requests') {
    return true
  }
  if (preset === 'merged') {
    return row.state === 'merged'
  }
  if (preset === 'closed') {
    return row.state === 'closed'
  }
  return true
}

export function cnbCheckStateToSummary(
  checks: CnbCheckState | null | undefined,
  summary?: { total: number; passed: number; failed: number; pending: number } | null
): ProviderCheckSummary | undefined {
  if (summary && summary.total > 0) {
    const state =
      summary.failed > 0
        ? 'failure'
        : summary.pending > 0
          ? 'pending'
          : summary.passed > 0
            ? 'success'
            : 'neutral'
    const neutral = Math.max(0, summary.total - summary.passed - summary.failed - summary.pending)
    return {
      state,
      total: summary.total,
      passed: summary.passed,
      failed: summary.failed,
      pending: summary.pending,
      neutral
    }
  }
  if (!checks) {
    return undefined
  }
  return {
    state: checks,
    total: 1,
    passed: checks === 'success' ? 1 : 0,
    failed: checks === 'failure' ? 1 : 0,
    pending: checks === 'pending' ? 1 : 0,
    neutral: checks === 'neutral' ? 1 : 0
  }
}

export function cnbTaskStateToMobileState(
  state: CnbTaskRow['state'],
  isDraft: boolean
): CnbWorkItem['state'] {
  if (state === 'open' && isDraft) {
    return 'draft'
  }
  return state
}

export type CnbTaskRowInput = {
  repoSlug: string
  number: number
  title: string
  url: string
  state: CnbTaskRow['state']
  isDraft?: boolean
  author?: string | null
  assignees?: string[]
  labels: { name: string; color?: string | null }[]
  reviewers?: { login: string; reviewState?: string | null }[]
  checks?: CnbCheckState | null
  mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN' | null
  updatedAt?: string | null
}

export function createCnbTask(
  repo: RepoSummary,
  row: CnbTaskRowInput,
  kind: CnbTaskKind
): Extract<TaskItem, { provider: 'cnb' }> {
  const type: CnbWorkItem['type'] = kind === 'pull-requests' ? 'pr' : 'issue'
  const state = cnbTaskStateToMobileState(row.state, row.isDraft === true)
  const labels = row.labels.map((label) => label.name).filter(Boolean)
  const updatedAt = row.updatedAt ?? ''
  const source: CnbWorkItem = {
    id: `cnb:${repo.id}:${type}:${row.number}`,
    type,
    number: row.number,
    title: row.title,
    state,
    url: row.url,
    labels,
    updatedAt,
    author: row.author ?? null,
    assignees: row.assignees ?? [],
    reviewers: row.reviewers ?? [],
    checksSummary: cnbCheckStateToSummary(row.checks),
    mergeable: row.mergeable ?? undefined,
    repoId: repo.id,
    repoName: repo.displayName,
    repoSlug: row.repoSlug
  }
  return {
    key: source.id,
    provider: 'cnb',
    title: row.title,
    subtitle: `${repo.displayName} · #${row.number}`,
    status: state,
    updatedAt,
    source
  }
}

export function cnbTaskFailureMessage(reason: string, t: Translate): string {
  switch (reason) {
    case 'not-connected':
      return t(
        'tasks.cnb.notConnected',
        'Connect CNB in Integrations on your desktop to browse tasks.'
      )
    case 'forbidden':
      return t('tasks.cnb.forbidden', 'CNB rejected this request. Check your token permissions.')
    case 'not-found':
      return t('tasks.cnb.notFound', 'This CNB item could not be found.')
    case 'repository-unavailable':
    case 'repositories-unavailable':
      return t('tasks.cnb.repositoryUnavailable', 'No CNB repositories are available on this host.')
    default:
      return t('tasks.cnb.requestFailed', 'Could not load CNB tasks. Check your CNB connection.')
  }
}
