import { describe, expect, it } from 'vitest'
import { normalizeWorkspaceAttachmentUpdate } from '../../../../../shared/workspace-attachments/workspace-attachments'
import { resolveInitialLinkedWorkItemSlots } from './workspace-identity-state'

describe('resolveInitialLinkedWorkItemSlots', () => {
  it('does not populate legacy GitLab or GitHub slots for CNB issues or PRs', () => {
    const cnbIssue = {
      provider: 'cnb' as const,
      type: 'issue' as const,
      number: 129,
      title: 'CNB issue',
      url: 'https://cnb.cool/nanzhaigame-xpy/mida2025/-/issues/129',
      repoId: 'repo-1'
    }
    const issueSlots = resolveInitialLinkedWorkItemSlots({
      initialLinkedWorkItem: cnbIssue,
      linkedWorkItemSeedIdentity: null,
      newWorkspaceDraft: null,
      persistDraft: false
    })
    expect(issueSlots).toEqual({
      linkedIssue: '',
      linkedPR: null,
      linkedGitLabIssue: null,
      linkedGitLabMR: null
    })

    const normalized = normalizeWorkspaceAttachmentUpdate(undefined, {
      linkedWorkItem: cnbIssue,
      ...(issueSlots.linkedGitLabIssue !== null
        ? { linkedGitLabIssue: issueSlots.linkedGitLabIssue }
        : {})
    })
    expect(normalized.linkedItems).toEqual([cnbIssue])

    const cnbPr = {
      provider: 'cnb' as const,
      type: 'pr' as const,
      number: 57,
      title: 'CNB pull request',
      url: 'https://cnb.cool/nanzhaigame-xpy/mida2025/-/pulls/57',
      repoId: 'repo-1'
    }
    expect(
      resolveInitialLinkedWorkItemSlots({
        initialLinkedWorkItem: cnbPr,
        linkedWorkItemSeedIdentity: null,
        newWorkspaceDraft: null,
        persistDraft: false
      })
    ).toEqual({
      linkedIssue: '',
      linkedPR: null,
      linkedGitLabIssue: null,
      linkedGitLabMR: null
    })
  })

  it('populates legacy provider slots only for matching GitHub and GitLab items', () => {
    expect(
      resolveInitialLinkedWorkItemSlots({
        initialLinkedWorkItem: {
          provider: 'gitlab',
          type: 'issue',
          number: 42,
          title: 'GitLab issue',
          url: 'https://gitlab.example.com/group/project/-/issues/42'
        },
        linkedWorkItemSeedIdentity: null,
        newWorkspaceDraft: null,
        persistDraft: false
      })
    ).toEqual({
      linkedIssue: '',
      linkedPR: null,
      linkedGitLabIssue: 42,
      linkedGitLabMR: null
    })

    expect(
      resolveInitialLinkedWorkItemSlots({
        initialLinkedWorkItem: {
          provider: 'github',
          type: 'pr',
          number: 88,
          title: 'GitHub PR',
          url: 'https://github.com/org/repo/pull/88'
        },
        linkedWorkItemSeedIdentity: null,
        newWorkspaceDraft: null,
        persistDraft: false
      })
    ).toEqual({
      linkedIssue: '',
      linkedPR: 88,
      linkedGitLabIssue: null,
      linkedGitLabMR: null
    })
  })
})
