import { lstat, readFile, realpath, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import { toHostFilesystemPath } from '../../filesystem/host-tree-removal'
import { windowsLongPathGitArgs } from '../../../shared/git/compatibility/windows-long-path-git-args'
import { getRegisteredDeletableWorktree } from '../removal/worktree-removal-safety'
import {
  CLIENT_REMOVAL_HOME,
  containsPath,
  getPathOps
} from '../removal/worktree-removal-home-guard'
import { readCheckoutMarkerState } from '../removal/worktree-removal-gitdir-identity'

export type RecycleScope = { repoId: string; repoPath: string; root: string }
export type RecycleCheckout = {
  path: string
  physicalPath: string
  identity: string
  rootIdentity: string
  admin: string
  adminIdentity: string
  marker: string
  createdAt: number
}

export function recycleGit(cwd: string, args: string[], timeout = 30_000) {
  return gitExecFileAsync([...windowsLongPathGitArgs(cwd), ...args], {
    cwd,
    hostGit: true,
    timeout,
    terminationBarrier: process.platform === 'win32' ? true : 'wait-for-posix-group'
  })
}

async function directoryIdentity(path: string) {
  const entry = await lstat(toHostFilesystemPath(path), { bigint: true })
  if (!entry.isDirectory() || entry.ino <= 0n) {
    throw new Error(`Could not verify the recycle directory: ${path}`)
  }
  return {
    identity: `${entry.dev}:${entry.ino}:${entry.birthtimeNs}`,
    createdAt: Number(entry.birthtimeMs),
    device: entry.dev
  }
}

export async function captureRecycleCheckoutProof(path: string) {
  const [entry, marker] = await Promise.all([
    directoryIdentity(path),
    readCheckoutMarkerState(path)
  ])
  if (marker.kind !== 'file') {
    return undefined
  }
  return { directoryIdentity: entry.identity, marker: marker.identity }
}

export async function pinRecycleCheckout(
  scope: RecycleScope,
  requestedPath: string
): Promise<{
  checkout: RecycleCheckout
  git: Awaited<ReturnType<typeof readWorktreeList>>[number]
}> {
  const listing = await readWorktreeList(scope.repoPath)
  const git = getRegisteredDeletableWorktree(
    scope.repoPath,
    requestedPath,
    listing,
    CLIENT_REMOVAL_HOME
  )
  const path = git.path
  const paths = getPathOps(scope.root, path)
  if (!containsPath(scope.root, path, paths) || areWorktreePathsEqual(scope.root, path)) {
    throw new Error('The workspace is outside the current workspace root.')
  }
  const [physicalRoot, physicalPath, root, entry, marker, gitDirectory, commonDirectory] =
    await Promise.all([
      realpath(scope.root),
      realpath(path),
      directoryIdentity(scope.root),
      directoryIdentity(path),
      readCheckoutMarkerState(path),
      recycleGit(path, ['rev-parse', '--absolute-git-dir']),
      recycleGit(scope.repoPath, ['rev-parse', '--git-common-dir'])
    ])
  if (
    !areWorktreePathsEqual(physicalPath, join(physicalRoot, relative(scope.root, path))) ||
    root.device !== entry.device ||
    marker.kind !== 'file'
  ) {
    throw new Error('The workspace root or Git marker could not be verified.')
  }
  const admin = resolve(path, gitDirectory.stdout.trim())
  const common = await realpath(resolve(scope.repoPath, commonDirectory.stdout.trim()))
  const worktrees = join(common, 'worktrees')
  const physicalAdmin = await realpath(admin)
  if (
    !areWorktreePathsEqual(physicalAdmin, admin) ||
    !areWorktreePathsEqual(dirname(physicalAdmin), worktrees)
  ) {
    throw new Error('The workspace does not have a registered Git administration directory.')
  }
  const gitdirBacklink = (
    await readFile(toHostFilesystemPath(join(admin, 'gitdir')), 'utf8')
  ).trimEnd()
  const linkedMarker = isAbsolute(gitdirBacklink) ? gitdirBacklink : resolve(admin, gitdirBacklink)
  if (!areWorktreePathsEqual(await realpath(linkedMarker), join(physicalPath, '.git'))) {
    throw new Error('Git administration points to a different checkout.')
  }
  return {
    git,
    checkout: {
      path,
      physicalPath,
      identity: entry.identity,
      rootIdentity: root.identity,
      admin,
      adminIdentity: (await directoryIdentity(admin)).identity,
      marker: marker.identity,
      createdAt: entry.createdAt
    }
  }
}

export async function verifyRecycleCheckout(
  scope: RecycleScope,
  expected: RecycleCheckout
): Promise<void> {
  const [root, entry, marker, physicalPath, admin] = await Promise.all([
    directoryIdentity(scope.root),
    directoryIdentity(expected.path),
    readCheckoutMarkerState(expected.path),
    realpath(expected.path),
    directoryIdentity(expected.admin)
  ])
  if (
    entry.identity !== expected.identity ||
    root.identity !== expected.rootIdentity ||
    admin.identity !== expected.adminIdentity ||
    marker.kind !== 'file' ||
    marker.identity !== expected.marker ||
    !areWorktreePathsEqual(physicalPath, expected.physicalPath)
  ) {
    throw new Error(`The checkout at ${expected.path} was replaced.`)
  }
}

export async function recycleLockMatches(
  checkout: RecycleCheckout,
  reason: string
): Promise<boolean> {
  const lock = toHostFilesystemPath(join(checkout.admin, 'locked'))
  const info = await lstat(lock).catch((error: unknown) => {
    if (getErrorCode(error) === 'ENOENT') {
      return null
    }
    throw error
  })
  return Boolean(
    info?.isFile() && info.size <= 128 && (await readFile(lock, 'utf8')) === `${reason}\n`
  )
}

export async function acquireRecycleLock(checkout: RecycleCheckout, reason: string): Promise<void> {
  await writeFile(toHostFilesystemPath(join(checkout.admin, 'locked')), `${reason}\n`, {
    flag: 'wx',
    flush: true
  })
}

export async function releaseRecycleLock(checkout: RecycleCheckout, reason: string): Promise<void> {
  if (!(await recycleLockMatches(checkout, reason))) {
    throw new Error(`The Git lock for ${checkout.path} changed.`)
  }
  await unlink(toHostFilesystemPath(join(checkout.admin, 'locked')))
}

export async function resolveRecycleCommit(repoPath: string, ref: string): Promise<string> {
  const { stdout } = await recycleGit(repoPath, [
    'rev-parse',
    '--verify',
    '--end-of-options',
    `${ref}^{commit}`
  ])
  const commit = stdout.trim()
  if (!/^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(commit)) {
    throw new Error(`Could not verify the base commit for ${ref}.`)
  }
  return commit
}

export async function readRecycleGitPaths(
  checkout: RecycleCheckout,
  baseCommit: string
): Promise<[string[], string[]]> {
  const [status, index, base] = await Promise.all([
    recycleGit(checkout.path, [
      'status',
      '--porcelain=v1',
      '-z',
      '-uno',
      '--ignore-submodules=none'
    ]),
    recycleGit(checkout.path, ['ls-files', '-v', '-z']),
    recycleGit(checkout.path, ['ls-tree', '-r', '--name-only', '-z', baseCommit])
  ])
  if (status.stdout) {
    throw new Error('Commit or remove tracked changes before recycling this workspace.')
  }
  for (const name of [
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'REBASE_HEAD',
    'rebase-apply',
    'rebase-merge',
    'sequencer',
    'BISECT_START',
    'index.lock',
    'info/sparse-checkout'
  ]) {
    try {
      await lstat(toHostFilesystemPath(join(checkout.admin, name)))
    } catch (error) {
      if (getErrorCode(error) === 'ENOENT') {
        continue
      }
      throw error
    }
    throw new Error(`Git is using this checkout (${name}).`)
  }
  const indexed = index.stdout
    .split('\0')
    .filter(Boolean)
    .map((path) => {
      if (!path.startsWith('H ')) {
        throw new Error('Recycle requires a complete index without hidden or sparse entries.')
      }
      return path.slice(2)
    })
  return [indexed, base.stdout.split('\0').filter(Boolean)]
}
