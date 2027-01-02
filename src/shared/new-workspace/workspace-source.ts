import { isCnbHost, parseCnbWorkItemUrl } from '../cnb/cnb-work-item-url'
import type { GitLabProjectRef } from '../gitlab/gitlab-types'
import { parseJiraIssueUrl } from '../jira/jira-issue-url'
import { getLinearOrganizationUrlKeyFromIssueUrl } from '../linear/links'
import { branchRefLabel } from '../git/refs/branch-ref-label'
import type { WorkspaceLinkedItem as FolderWorkspaceLinkedTask } from '../worktree/types'
import type { JiraIssue } from '../jira/jira-types'
import type { LinearIssue } from '../linear/issue-types'
import {
  getLinkedWorkItemWorkspaceName,
  type WorkspaceIntentName,
  type WorkspaceSeedNameOptions,
  type WorkspaceIntentWorkItem
} from '../workspace/naming/workspace-name'
import { isWorkItemLookupText } from './work-item-lookup-text'

export type WorkspaceSourceProvider = FolderWorkspaceLinkedTask['provider']

export type WorkspaceSourceLinkedItem = FolderWorkspaceLinkedTask & {
  projectRef?: GitLabProjectRef
  linearWorkspaceId?: string
  linearOrganizationUrlKey?: string
  linearBranchName?: string
}

export type GitHubWorkspaceSource = WorkspaceSourceLinkedItem & {
  provider: 'github'
  type: 'issue' | 'pr'
}

export type GitLabWorkspaceSource = WorkspaceSourceLinkedItem & {
  provider: 'gitlab'
  type: 'issue' | 'mr'
}

export type LinearWorkspaceSource = WorkspaceSourceLinkedItem & {
  provider: 'linear'
  type: 'issue'
}

export type JiraWorkspaceSource = WorkspaceSourceLinkedItem & {
  provider: 'jira'
  type: 'issue'
}

export type CnbWorkspaceSource = WorkspaceSourceLinkedItem & {
  provider: 'cnb'
  type: 'issue' | 'pr'
}

export type WorkspaceSourceItemLike = Omit<WorkspaceSourceLinkedItem, 'provider'> & {
  provider?: WorkspaceSourceProvider
}

export type WorkspaceSourceSelectionKind =
  | 'github-pr'
  | 'github-issue'
  | 'gitlab-mr'
  | 'gitlab-issue'
  | 'cnb-pr'
  | 'cnb-issue'
  | 'branch'
  | 'linear'
  | 'jira'

export type WorkspaceSourceSelection = {
  kind: WorkspaceSourceSelectionKind
  label: string
  url?: string
}

const GITLAB_ISSUE_PATH_RE = /\/-\/(?:issues|work_items)\//i

export function isGitLabIssueUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    if (isCnbHost(parsed.hostname)) {
      return false
    }
    return GITLAB_ISSUE_PATH_RE.test(parsed.pathname)
  } catch {
    return GITLAB_ISSUE_PATH_RE.test(url)
  }
}

function isJiraIssueUrl(url: string): boolean {
  return parseJiraIssueUrl(url) !== null
}

export function getWorkspaceSourceProvider(item: WorkspaceSourceItemLike): WorkspaceSourceProvider {
  if (item.provider) {
    return item.provider
  }
  if (item.linearIdentifier) {
    return 'linear'
  }
  if (item.jiraIdentifier || isJiraIssueUrl(item.url)) {
    return 'jira'
  }
  if (parseCnbWorkItemUrl(item.url) !== null) {
    return 'cnb'
  }
  if (item.type === 'mr' || isGitLabIssueUrl(item.url)) {
    return 'gitlab'
  }
  if (item.number === 0 && !item.url.includes('github.com')) {
    return 'linear'
  }
  return 'github'
}

export function buildGitHubWorkspaceSource(item: {
  type: 'issue' | 'pr'
  number: number
  title: string
  url: string
  repoId?: string
}): GitHubWorkspaceSource {
  return { provider: 'github', ...item }
}

export function buildGitLabWorkspaceSource(item: {
  projectRef?: GitLabProjectRef
  type: 'issue' | 'mr'
  number: number
  title: string
  url: string
  repoId?: string
}): GitLabWorkspaceSource {
  return { provider: 'gitlab', ...item }
}

export function getUsableLinearBranchName(
  branchName: string | null | undefined
): string | undefined {
  // Only nonblank values enter exact Git-ref overrides; missing names retain generated fallback.
  return branchName?.trim() || undefined
}

export function buildLinearWorkspaceSource(
  issue: Pick<LinearIssue, 'identifier' | 'title' | 'url' | 'workspaceId' | 'branchName'>
): LinearWorkspaceSource {
  const organizationUrlKey = getLinearOrganizationUrlKeyFromIssueUrl(issue.url)
  const branchName = getUsableLinearBranchName(issue.branchName)
  return {
    provider: 'linear',
    type: 'issue',
    // Why: Linear uses a string identifier; numeric issue metadata must stay empty.
    number: 0,
    title: issue.title,
    url: issue.url,
    linearIdentifier: issue.identifier,
    ...(issue.workspaceId ? { linearWorkspaceId: issue.workspaceId } : {}),
    ...(organizationUrlKey ? { linearOrganizationUrlKey: organizationUrlKey } : {}),
    ...(branchName ? { linearBranchName: branchName } : {})
  }
}

export function buildJiraWorkspaceSource(
  issue: Pick<JiraIssue, 'key' | 'title' | 'url'>
): JiraWorkspaceSource {
  return {
    provider: 'jira',
    type: 'issue',
    number: 0,
    title: issue.title,
    url: issue.url,
    jiraIdentifier: issue.key
  }
}

export function buildCnbWorkspaceSource(item: {
  type: 'issue' | 'pr'
  number: number
  title: string
  url: string
  repoId?: string
}): CnbWorkspaceSource {
  return {
    provider: 'cnb',
    type: item.type,
    number: item.number,
    title: item.title,
    url: item.url,
    ...(item.repoId ? { repoId: item.repoId } : {})
  }
}

export function shouldApplyWorkspaceSourceAutoName(args: {
  currentName: string
  lastAutoName: string
  lookupTextIsQuery?: boolean
}): boolean {
  return (
    !args.currentName.trim() ||
    args.currentName === args.lastAutoName ||
    // A selected source exposes a name field; its manual edits are no longer lookup queries.
    (args.lookupTextIsQuery !== false && isWorkItemLookupText(args.currentName))
  )
}

function toWorkspaceIntentItem(item: WorkspaceSourceItemLike): WorkspaceIntentWorkItem {
  return { ...item, provider: getWorkspaceSourceProvider(item) }
}

export function getWorkspaceSourceName(
  item: WorkspaceSourceItemLike,
  options?: WorkspaceSeedNameOptions
): WorkspaceIntentName {
  return getLinkedWorkItemWorkspaceName(toWorkspaceIntentItem(item), options)
}

export function buildWorkspaceSourceSelection(args: {
  linkedWorkItem: WorkspaceSourceItemLike | null
  baseBranch?: string
}): WorkspaceSourceSelection | null {
  const { linkedWorkItem, baseBranch } = args
  if (!linkedWorkItem) {
    return baseBranch ? { kind: 'branch', label: branchRefLabel(baseBranch) } : null
  }
  const provider = getWorkspaceSourceProvider(linkedWorkItem)
  const kind: WorkspaceSourceSelectionKind =
    provider === 'linear'
      ? 'linear'
      : provider === 'jira'
        ? 'jira'
        : provider === 'gitlab'
          ? linkedWorkItem.type === 'mr'
            ? 'gitlab-mr'
            : 'gitlab-issue'
          : provider === 'cnb'
            ? linkedWorkItem.type === 'pr'
              ? 'cnb-pr'
              : 'cnb-issue'
            : linkedWorkItem.type === 'pr'
              ? 'github-pr'
              : 'github-issue'
  return {
    kind,
    label:
      provider === 'linear' || provider === 'jira' || linkedWorkItem.number === 0
        ? linkedWorkItem.title
        : `#${linkedWorkItem.number} ${linkedWorkItem.title}`,
    url: linkedWorkItem.url
  }
}

export function shouldPreserveWorkspaceSourceOnRepoChange(
  item: WorkspaceSourceItemLike | null
): boolean {
  if (!item) {
    return false
  }
  const provider = getWorkspaceSourceProvider(item)
  return provider === 'linear' || provider === 'jira'
}
