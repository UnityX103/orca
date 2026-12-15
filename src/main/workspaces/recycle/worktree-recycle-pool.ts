import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  WORKTREE_RECYCLE_LOCK_PREFIX,
  worktreeRecycleSettings,
  type WorktreePoolStatus
} from '../../../shared/worktree/recycle/worktree-recycle-types'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { bumpWorktreeScanGeneration } from '../../git/worktrees/catalog/worktree-scan-cache'
import { getWorktreeSharedLinkPathsAsync } from '../../git/worktrees/content-paths/worktree-shared-directories'
import {
  acquireRecycleLock,
  pinRecycleCheckout,
  readRecycleGitPaths,
  recycleGit,
  recycleLockMatches,
  resolveRecycleCommit,
  verifyExistingRecycleCheckoutAge,
  verifyRecycleCheckout,
  type RecycleScope
} from './worktree-recycle-git'
import { buildRecyclePlan, applyRecyclePlan } from './worktree-recycle-manifest'
import {
  entryScopeKey,
  getRecycleEntry,
  readRecycleEntries,
  withRecycleJournal,
  writeRecycleEntry,
  type RecycleEntry
} from './worktree-recycle-journal'
import { runRecycleRule } from './worktree-recycle-rule'

export function recycleLockReason(entry: RecycleEntry): string {
  return `${WORKTREE_RECYCLE_LOCK_PREFIX}${entry.id}:${entry.generation}`
}

export function selectIdleRecycleEntries(directory: string, scope: RecycleScope): RecycleEntry[] {
  return readRecycleEntries(directory).filter(
    (entry) => entry.phase === 'idle' && entryScopeKey(entry.scope) === entryScopeKey(scope)
  )
}

export function recyclePoolStatus(
  directory: string | undefined,
  repo: Pick<Repo, 'id' | 'worktreeRecycle'> & { path?: string }
): WorktreePoolStatus {
  const settings = worktreeRecycleSettings(repo.worktreeRecycle)
  const rows = (directory ? readRecycleEntries(directory) : []).filter(
    (row) =>
      row.scope.repoId === repo.id &&
      (repo.path === undefined || areWorktreePathsEqual(row.scope.repoPath, repo.path)) &&
      row.phase !== 'active' &&
      row.phase !== 'evicted'
  )
  const idle = rows
    .filter((row) => row.phase === 'idle')
    .toSorted(
      (left, right) =>
        (settings.cleanupOrder === 'newest' ? -1 : 1) *
        (left.checkout.createdAt - right.checkout.createdAt || left.id.localeCompare(right.id))
    )
  const excess =
    settings.enabled && settings.idleLimit > 0 ? Math.max(0, idle.length - settings.idleLimit) : 0
  return {
    enabled: settings.enabled && settings.idleLimit > 0,
    limit: settings.idleLimit,
    excess,
    directories: [...idle, ...rows.filter((row) => row.phase !== 'idle')].map((row) => ({
      id: row.id,
      generation: row.generation,
      path: row.checkout.path,
      root: row.scope.root,
      createdAt: row.checkout.createdAt,
      branch: row.branch,
      baseCommit: row.baseCommit,
      state: row.phase === 'idle' ? 'idle' : 'pending',
      ...(row.phase === 'idle'
        ? {}
        : {
            diagnostic: row.diagnostic ?? `Incomplete Git recycle transaction (${row.phase}).`
          })
    })),
    suggested: idle.slice(0, excess).map(({ id, generation }) => ({ id, generation }))
  }
}

export async function verifyIdleRecycleEntry(entry: RecycleEntry): Promise<void> {
  const { scope, checkout } = entry
  await verifyRecycleCheckout(scope, checkout)
  const worktrees = await readWorktreeList(scope.repoPath)
  const registered = worktrees.find((worktree) =>
    areWorktreePathsEqual(worktree.path, checkout.path)
  )
  if (
    !registered ||
    registered.branch ||
    registered.head !== entry.baseCommit ||
    registered.lockReason !== recycleLockReason(entry) ||
    !(await recycleLockMatches(checkout, recycleLockReason(entry)))
  ) {
    throw new Error(`The parked checkout or Git lock changed: ${checkout.path}`)
  }
}

export async function quarantineRecycleEntry(
  directory: string,
  entry: RecycleEntry,
  error: unknown
): Promise<void> {
  const detail = error instanceof Error ? error.message : String(error)
  const diagnostic = `${entry.phase}: ${detail}`.slice(0, 1600)
  await writeRecycleEntry(directory, {
    ...entry,
    phase: 'pending',
    interruptedPhase: entry.interruptedPhase ?? entry.phase,
    diagnostic
  })
}

export async function recycleAuditScope(repo: Repo, physicalPath: string) {
  return {
    repoPath: repo.path,
    worktreePath: physicalPath,
    managedLinks: await getWorktreeSharedLinkPathsAsync(repo)
  }
}

export function parkWorkspaceForRecycle(args: {
  directory: string
  scope: RecycleScope
  repo: Repo
  path: string
  instanceId: string
  checkoutProof?: { directoryIdentity: string; marker: string }
  orcaCreatedAt?: number
  baseRef: string
  approvedRuleHash?: string
  expectedRuleHash?: string
  authorize: () => Promise<void>
  quiesce: () => Promise<{ finish: (retired: boolean) => Promise<void> }>
  retire: () => Promise<void>
}): Promise<{ clean: string[]; pool: WorktreePoolStatus }> {
  return withRecycleJournal(args.directory, async () => {
    const { directory, scope, repo } = args
    const settings = worktreeRecycleSettings(repo.worktreeRecycle)
    if (!settings.enabled || settings.idleLimit === 0) {
      throw new Error('Workspace recycling is disabled for this project.')
    }
    const [{ checkout, git }, baseCommit] = await Promise.all([
      pinRecycleCheckout(scope, args.path),
      resolveRecycleCommit(repo.path, args.baseRef)
    ])
    if (git.locked || !git.branch.startsWith('refs/heads/')) {
      throw new Error('Only an unlocked worktree on a local branch can be recycled.')
    }
    if (
      args.checkoutProof &&
      (args.checkoutProof.directoryIdentity !== checkout.identity ||
        args.checkoutProof.marker !== checkout.marker)
    ) {
      throw new Error('The original workspace checkout was replaced.')
    }
    if (!args.checkoutProof && args.orcaCreatedAt !== undefined) {
      await verifyExistingRecycleCheckoutAge(checkout, args.orcaCreatedAt)
    }
    const previous = getRecycleEntry(directory, scope.repoId, checkout.path)
    if (
      previous &&
      previous.phase !== 'evicted' &&
      (previous.phase !== 'active' ||
        previous.nextInstanceId !== args.instanceId ||
        previous.checkout.identity !== checkout.identity)
    ) {
      throw new Error('The recycle journal already binds this directory to a different workspace.')
    }
    let entry: RecycleEntry = {
      hostId: 'local',
      scope,
      checkout,
      baseCommit,
      instanceId: args.instanceId,
      branch: git.branch,
      id: previous?.id ?? randomUUID(),
      generation: (previous?.generation ?? 0) + 1,
      keep: [],
      phase: 'checking',
      checking: { head: git.head, previous }
    }
    const save = async (phase: RecycleEntry['phase']): Promise<void> => {
      entry = { ...entry, phase }
      await writeRecycleEntry(directory, entry)
    }
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await save('checking')
    const reason = recycleLockReason(entry)
    const verify = async () => {
      await verifyRecycleCheckout(scope, checkout)
      if (!(await recycleLockMatches(checkout, reason))) {
        throw new Error('The recycle Git lock changed.')
      }
    }
    let gate: Awaited<ReturnType<typeof args.quiesce>> | undefined
    let retired = false
    try {
      await args.authorize()
      const initialGitPaths = await readRecycleGitPaths(checkout, baseCommit)
      const manifest = await runRecycleRule({
        repo,
        worktreePath: checkout.path,
        baseRef: args.baseRef,
        baseCommit,
        branch: git.branch.slice('refs/heads/'.length),
        approvedRuleHash: args.approvedRuleHash,
        expectedRuleHash: args.expectedRuleHash,
        profileDirectory: directory
      })
      const auditScope = await recycleAuditScope(repo, checkout.physicalPath)
      const inspect = async (gitPaths?: Awaited<ReturnType<typeof readRecycleGitPaths>>) =>
        buildRecyclePlan(
          auditScope,
          manifest,
          gitPaths ?? (await readRecycleGitPaths(checkout, baseCommit))
        )
      const before = await inspect(initialGitPaths)
      gate = await args.quiesce()
      await args.authorize()
      await verifyRecycleCheckout(scope, checkout)
      const current = (await readWorktreeList(scope.repoPath)).find((row) =>
        areWorktreePathsEqual(row.path, checkout.path)
      )
      if (current?.head !== git.head || current.branch !== git.branch || current.locked) {
        throw new Error('The task branch changed while preparing to recycle.')
      }
      await save('parking')
      await acquireRecycleLock(checkout, reason)
      bumpWorktreeScanGeneration(repo.path)
      await verify()
      await recycleGit(
        checkout.path,
        [
          'checkout',
          '--detach',
          '--no-recurse-submodules',
          '--no-overwrite-ignore',
          baseCommit,
          '--'
        ],
        { timeout: 180_000 }
      )
      await verifyIdleRecycleEntry(entry)
      const clean = await inspect()
      const fingerprint = (items: typeof before.keep) =>
        items
          .map((item) => `${item.path}:${item.identity}`)
          .sort()
          .join('\n')
      if (
        fingerprint(before.keep) !== fingerprint(clean.keep) ||
        fingerprint(before.clean) !== fingerprint(clean.clean)
      ) {
        throw new Error('Local recycle targets changed during checkout.')
      }
      entry = { ...entry, keep: manifest.keep, declared: manifest.declared }
      await save('cleaning')
      await applyRecyclePlan(checkout.physicalPath, clean, verify)
      await save('retiring')
      await args.retire()
      retired = true
      await verifyIdleRecycleEntry(entry)
      entry = { ...entry, checking: undefined }
      await save('idle')
      const paths = clean.clean.map((path) => path.path)
      console.info('[worktree-recycle] parked', {
        path: checkout.path,
        generation: entry.generation,
        baseCommit,
        clean: paths
      })
      return { clean: paths, pool: recyclePoolStatus(directory, repo) }
    } catch (error) {
      await (entry.phase === 'checking'
        ? writeRecycleEntry(directory, previous ?? entry, previous === undefined)
        : quarantineRecycleEntry(directory, entry, error))
      throw error
    } finally {
      await gate?.finish(retired)
      bumpWorktreeScanGeneration(repo.path)
    }
  })
}
