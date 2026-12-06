import { randomUUID } from 'node:crypto'
import type { Repo } from '../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { worktreeRecycleSettings } from '../../../shared/worktree/recycle/worktree-recycle-types'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { bumpWorktreeScanGeneration } from '../../git/worktrees/catalog/worktree-scan-cache'
import {
  recycleGit,
  readRecycleGitPaths,
  resolveRecycleCommit,
  releaseRecycleLock,
  verifyRecycleCheckout,
  recycleLockMatches,
  type RecycleScope
} from './worktree-recycle-git'
import { buildRecyclePlan } from './worktree-recycle-manifest'
import {
  withRecycleJournal,
  writeRecycleEntry,
  type RecycleEntry
} from './worktree-recycle-journal'
import {
  quarantineRecycleEntry,
  recycleAuditScope,
  recycleLockReason,
  selectIdleRecycleEntries,
  verifyIdleRecycleEntry
} from './worktree-recycle-pool'

export type RecycledCheckoutClaim = {
  path: string
  instanceId: string
  checkout: () => Promise<GitWorktreeInfo>
  publish: (flushMetadata: () => Promise<void>) => Promise<void>
  finish: () => Promise<void>
}

export function reserveRecycledCheckout(args: {
  directory: string
  scope: RecycleScope
  repo: Repo
  branch: string
  baseRef: string
  canClaim: (path: string, physicalPath: string) => boolean
  releasePath?: () => void
  assertUnused: (path: string) => Promise<void>
}): Promise<RecycledCheckoutClaim | undefined> {
  return withRecycleJournal(args.directory, async () => {
    const settings = worktreeRecycleSettings(args.repo.worktreeRecycle)
    if (!settings.enabled || settings.idleLimit === 0) {
      return
    }
    const entries = selectIdleRecycleEntries(args.directory, args.scope)
    if (entries.length === 0) {
      return
    }
    const commit = await resolveRecycleCommit(args.scope.repoPath, args.baseRef)
    for (const entry of entries) {
      if (!args.canClaim(entry.checkout.path, entry.checkout.physicalPath)) {
        continue
      }
      let reserved = false
      try {
        try {
          await verifyIdleRecycleEntry(entry)
        } catch (error) {
          await quarantineRecycleEntry(args.directory, entry, error)
          continue
        }
        try {
          await args.assertUnused(entry.checkout.path)
          await buildRecyclePlan(
            await recycleAuditScope(args.repo, entry.checkout.physicalPath),
            { keep: entry.keep, clean: [], declared: entry.declared },
            await readRecycleGitPaths(entry.checkout, commit)
          )
        } catch {
          // A busy directory or an incompatible base can be retried by a later create.
          continue
        }
        const claim = await createClaim(
          args.directory,
          entry,
          args.branch,
          commit,
          args.assertUnused
        )
        reserved = true
        return claim
      } finally {
        if (!reserved) {
          args.releasePath?.()
        }
      }
    }
    return undefined
  })
}

async function createClaim(
  directory: string,
  original: RecycleEntry,
  branch: string,
  commit: string,
  assertUnused: (path: string) => Promise<void>
): Promise<RecycledCheckoutClaim> {
  const { scope, checkout } = original
  const reason = recycleLockReason(original)
  const instanceId = randomUUID()
  let entry: RecycleEntry = {
    ...original,
    nextInstanceId: instanceId,
    nextBranch: branch,
    nextBaseCommit: commit,
    phase: 'reserved'
  }
  await writeRecycleEntry(directory, entry)
  const save = async (phase: RecycleEntry['phase']): Promise<void> => {
    const update = { ...entry, phase }
    await writeRecycleEntry(directory, update)
    entry = update
  }
  const verify = async (): Promise<GitWorktreeInfo> => {
    await verifyRecycleCheckout(scope, checkout)
    const row = (await readWorktreeList(scope.repoPath)).find((git) =>
      areWorktreePathsEqual(git.path, checkout.path)
    )
    if (
      !row ||
      row.branch !== `refs/heads/${branch}` ||
      row.head !== commit ||
      row.lockReason !== reason ||
      !(await recycleLockMatches(checkout, reason))
    ) {
      throw new Error(`The reserved checkout changed: ${checkout.path}`)
    }
    return row
  }
  return {
    path: checkout.path,
    instanceId,
    checkout: () =>
      withRecycleJournal(directory, async () => {
        if (entry.phase !== 'reserved') {
          throw new Error('This recycle reservation has already been used.')
        }
        await verifyIdleRecycleEntry(original)
        await assertUnused(checkout.path)
        await save('claiming')
        await recycleGit(
          checkout.path,
          [
            'checkout',
            '--no-recurse-submodules',
            '--no-overwrite-ignore',
            '-b',
            branch,
            commit,
            '--'
          ],
          { timeout: 180_000 }
        )
        return { ...(await verify()), locked: false, lockReason: undefined }
      }),
    publish: (flushMetadata) =>
      withRecycleJournal(directory, async () => {
        if (entry.phase !== 'claiming') {
          throw new Error('The recycle reservation has no checked-out branch to publish.')
        }
        await verify()
        await save('publishing')
        await flushMetadata()
        await releaseRecycleLock(checkout, reason)
        await save('active')
        bumpWorktreeScanGeneration(scope.repoPath)
        console.info('[worktree-recycle] claimed', {
          path: checkout.path,
          generation: entry.generation,
          commit
        })
      }),
    finish: () =>
      withRecycleJournal(directory, async () => {
        if (entry.phase === 'reserved') {
          await writeRecycleEntry(directory, original)
        } else if (entry.phase !== 'active') {
          await quarantineRecycleEntry(
            directory,
            entry,
            new Error('Creation stopped before publishing the new workspace.')
          )
        }
        bumpWorktreeScanGeneration(scope.repoPath)
      })
  }
}
