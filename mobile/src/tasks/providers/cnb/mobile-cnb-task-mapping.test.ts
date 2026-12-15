import { describe, expect, it } from 'vitest'
import { getWorkspaceSourceProvider } from '../../../../../src/shared/new-workspace/workspace-source'
import { buildTaskWorkspaceCreateParams } from '../../../new-workspace/creation/workspace-create-params'
import { buildCnbListFilters, createCnbTask, rowMatchesCnbPreset } from './mobile-cnb-task-mapping'

const REPO = {
  id: 'repo-cnb-1',
  displayName: 'team/app',
  path: '/tmp/team-app'
}

describe('mobile CNB task mapping & workspace creation params', () => {
  it('maps CNB issue and builds linkedWorkItem + draft prompt for fix workflow', () => {
    const task = createCnbTask(
      REPO,
      {
        repoSlug: 'team/app',
        number: 42,
        title: 'Fix mobile preview crash',
        url: 'https://cnb.cool/team/app/-/issues/42',
        state: 'open',
        isDraft: false,
        author: 'alice',
        assignees: ['bob'],
        labels: [{ name: 'bug', color: '#ff0000' }],
        reviewers: [],
        checks: null,
        mergeable: null,
        updatedAt: '2026-12-15T00:00:00Z'
      },
      'issues'
    )

    expect(task.key).toBe('cnb:repo-cnb-1:issue:42')
    expect(task.provider).toBe('cnb')
    expect(task.source.type).toBe('issue')
    expect(task.source.labels).toEqual(['bug'])

    const params = buildTaskWorkspaceCreateParams({
      item: task,
      targetRepoId: REPO.id,
      setupDecision: 'inherit',
      agent: 'claude'
    })

    expect(params.repo).toBe('id:repo-cnb-1')
    expect(params.startupDraft).toBe('https://cnb.cool/team/app/-/issues/42')
    expect(params.createdWithAgent).toBe('claude')
    expect(params.linkedWorkItem).toEqual({
      provider: 'cnb',
      type: 'issue',
      repoId: 'repo-cnb-1',
      number: 42,
      title: 'Fix mobile preview crash',
      url: 'https://cnb.cool/team/app/-/issues/42'
    })
  })

  it('classifies CNB URLs as cnb instead of gitlab even without explicit provider', () => {
    expect(
      getWorkspaceSourceProvider({
        type: 'issue',
        number: 42,
        title: 'CNB issue',
        url: 'https://cnb.cool/team/app/-/issues/42'
      })
    ).toBe('cnb')
    expect(
      getWorkspaceSourceProvider({
        type: 'pr',
        number: 9,
        title: 'CNB PR',
        url: 'https://cnb.cool/team/app/-/pulls/9'
      })
    ).toBe('cnb')
  })

  it('separates merged and closed PRs locally and applies viewer filters', () => {
    expect(
      buildCnbListFilters({
        kind: 'pull-requests',
        preset: 'reviewing',
        keyword: 'auth',
        viewerUsername: 'alice'
      })
    ).toEqual({
      state: 'open',
      keyword: 'auth',
      authors: [],
      assignees: [],
      reviewers: ['alice'],
      labels: []
    })
    expect(rowMatchesCnbPreset('pull-requests', 'merged', { state: 'merged' })).toBe(true)
    expect(rowMatchesCnbPreset('pull-requests', 'merged', { state: 'closed' })).toBe(false)
    expect(rowMatchesCnbPreset('pull-requests', 'closed', { state: 'closed' })).toBe(true)
    expect(rowMatchesCnbPreset('pull-requests', 'closed', { state: 'merged' })).toBe(false)
  })
})
