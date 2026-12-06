import { expect, it } from 'vitest'
import { RepoUpdate } from '../../../shared/rpc-contract/projects/repo-params'
import type { Repo } from '../../../shared/repository/repo-types'
import { projectRepoRecycleForClient, stripRepoRecycleFields } from './repo-recycle-fields'

const settings = {
  enabled: true,
  cleanupOrder: 'oldest',
  idleLimit: 2,
  ruleScript: 'local rule'
} as const

it('keeps recycle fields out of generic repository update patches', () => {
  const updates = {
    displayName: 'Renamed',
    worktreeRecycle: settings,
    worktreeRecycleApprovedRuleHash: 'a'.repeat(64)
  }
  expect(stripRepoRecycleFields(updates)).toEqual({ displayName: 'Renamed' })
  expect(RepoUpdate.parse({ repo: 'fixture', updates }).updates).toEqual({ displayName: 'Renamed' })
})

it('projects recycle settings for clients without local scripts or approvals', () => {
  const row: Repo = {
    id: 'fixture',
    path: '/fixture',
    displayName: 'Fixture',
    badgeColor: '',
    addedAt: 0,
    worktreeRecycle: settings,
    worktreeRecycleApprovedRuleHash: 'a'.repeat(64)
  }
  const projected = projectRepoRecycleForClient(row)
  expect(projected.worktreeRecycle).toEqual({ ...settings, ruleScript: '' })
  expect(projected).not.toHaveProperty('worktreeRecycleApprovedRuleHash')
  expect(row.worktreeRecycle?.ruleScript).toBe('local rule')
})
