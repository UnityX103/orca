import { describe, expect, it } from 'vitest'
import { getWorkspaceSourceProvider, isGitLabIssueUrl } from './workspace-source'

describe('getWorkspaceSourceProvider', () => {
  it.each([
    'https://acme.jira.com/jira/software/c/projects/ENG/boards/1?selectedIssue=ENG-42',
    'https://jira.internal.example.com/browse/MY_PROJ-42',
    'https://jira.internal.example.com/issues/ENG-42'
  ])('classifies Jira URL %s as jira without provider metadata', (url) => {
    expect(getWorkspaceSourceProvider({ type: 'issue', number: 0, title: 'Fix login', url })).toBe(
      'jira'
    )
  })

  it('does not classify cnb.cool /-/issues URLs as GitLab issues', () => {
    const url = 'https://cnb.cool/nanzhaigame-xpy/mida2025/-/issues/129'
    expect(isGitLabIssueUrl(url)).toBe(false)
    expect(
      getWorkspaceSourceProvider({ type: 'issue', number: 129, title: 'CNB issue', url })
    ).toBe('cnb')
    expect(isGitLabIssueUrl('https://gitlab.example.com/group/project/-/issues/129')).toBe(true)
  })
})
