import { expect, it } from 'vitest'
import type { WorkspaceAttachment } from '../../../../../shared/worktree/types'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  buildCnbWorkItemWorkspaceAttachmentIndex,
  findCnbWorkItemWorkspaceAttachment,
  findCnbWorkItemWorkspaceAttachmentInIndex
} from './cnb-work-item-workspace-attachment'

it('requires a repository match for a folder attachment with a shared CNB issue number', () => {
  const issue: WorkspaceAttachment = { provider: 'cnb', type: 'issue', number: 7 }
  const folders = [
    makeWorktree({ id: 'folder:old', repoId: 'folder-project', linkedItems: [issue] }),
    makeWorktree({
      id: 'folder:other',
      repoId: 'folder-project',
      linkedItems: [{ ...issue, repoId: 'beta' }]
    }),
    makeWorktree({
      id: 'folder:pull',
      repoId: 'folder-project',
      linkedItems: [{ ...issue, type: 'pr', repoId: 'alpha' }]
    }),
    makeWorktree({
      id: 'folder:issue',
      repoId: 'folder-project',
      linkedItems: [{ ...issue, repoId: 'alpha' }]
    })
  ]

  expect(
    findCnbWorkItemWorkspaceAttachment(
      folders,
      'alpha',
      'issue',
      7,
      'https://cnb.cool/fixture/alpha/-/issues/7'
    )?.id
  ).toBe('folder:issue')
})

it('indexes active CNB attachments by type and number while skipping archived worktrees', () => {
  const worktrees = [
    makeWorktree({
      id: 'wt-archived',
      repoId: 'alpha',
      isArchived: true,
      linkedItems: [
        {
          provider: 'cnb',
          type: 'issue',
          number: 12,
          repoId: 'alpha',
          url: 'https://cnb.cool/fixture/alpha/-/issues/12'
        }
      ]
    }),
    makeWorktree({
      id: 'wt-beta',
      repoId: 'beta',
      linkedItems: [
        {
          provider: 'cnb',
          type: 'issue',
          number: 12,
          repoId: 'beta',
          url: 'https://cnb.cool/fixture/beta/-/issues/12'
        }
      ]
    }),
    makeWorktree({
      id: 'wt-alpha',
      repoId: 'alpha',
      linkedItems: [
        {
          provider: 'cnb',
          type: 'issue',
          number: 12,
          repoId: 'alpha',
          url: 'https://cnb.cool/fixture/alpha/-/issues/12'
        }
      ]
    })
  ]

  const index = buildCnbWorkItemWorkspaceAttachmentIndex(worktrees)
  expect(
    findCnbWorkItemWorkspaceAttachmentInIndex(
      index,
      'alpha',
      'issue',
      12,
      'https://cnb.cool/fixture/alpha/-/issues/12'
    )?.id
  ).toBe('wt-alpha')
  expect(
    findCnbWorkItemWorkspaceAttachmentInIndex(
      index,
      'beta',
      'issue',
      12,
      'https://cnb.cool/fixture/beta/-/issues/12'
    )?.id
  ).toBe('wt-beta')
  expect(findCnbWorkItemWorkspaceAttachmentInIndex(index, 'alpha', 'pr', 12)).toBeNull()
})
