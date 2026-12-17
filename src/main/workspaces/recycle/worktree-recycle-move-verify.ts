import { lstat, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { toHostFilesystemPath } from '../../filesystem/host-tree-removal'
import { containsPath, getPathOps } from '../removal/worktree-removal-home-guard'
import { readCheckoutMarkerState } from '../removal/worktree-removal-gitdir-identity'
import {
  recycleGit,
  recycleLockMatches,
  type RecycleCheckout,
  type RecycleScope
} from './worktree-recycle-git'

async function readDirectoryIdentity(path: string) {
  const entry = await lstat(toHostFilesystemPath(path), { bigint: true })
  if (!entry.isDirectory() || entry.ino <= 0n) {
    throw new Error(`Could not verify the recycle directory: ${path}`)
  }
  return {
    identity: `${entry.dev}:${entry.ino}:${entry.birthtimeNs}`,
    device: entry.dev
  }
}

export async function repinMovedRecycleCheckout(args: {
  scope: RecycleScope
  previous: RecycleCheckout
  targetPath: string
  expectedLockReason: string
  expectedBaseCommit: string
}): Promise<RecycleCheckout> {
  const { scope, previous, targetPath, expectedLockReason, expectedBaseCommit } = args
  const [listing, physicalRoot, physicalTarget] = await Promise.all([
    readWorktreeList(scope.repoPath),
    realpath(scope.root),
    realpath(targetPath)
  ])
  const row = listing.find((candidate) => areWorktreePathsEqual(candidate.path, targetPath))
  if (
    !row ||
    row.branch ||
    row.head !== expectedBaseCommit ||
    row.lockReason !== expectedLockReason
  ) {
    throw new Error(`Moved recycle checkout at ${targetPath} failed Git registration verification.`)
  }
  const listedPath = row.path
  const paths = getPathOps(scope.root, listedPath)
  const listedRoot = containsPath(scope.root, listedPath, paths) ? scope.root : physicalRoot
  if (
    !containsPath(listedRoot, listedPath, paths) ||
    areWorktreePathsEqual(listedRoot, listedPath)
  ) {
    throw new Error(`Moved recycle checkout ${targetPath} is outside the workspace root.`)
  }
  const [root, entry, marker, gitDirectory, admin] = await Promise.all([
    readDirectoryIdentity(scope.root),
    readDirectoryIdentity(listedPath),
    readCheckoutMarkerState(listedPath),
    recycleGit(listedPath, ['rev-parse', '--absolute-git-dir']),
    readDirectoryIdentity(previous.admin)
  ])
  if (
    entry.identity !== previous.identity ||
    root.identity !== previous.rootIdentity ||
    admin.identity !== previous.adminIdentity ||
    root.device !== entry.device ||
    marker.kind !== 'file' ||
    !areWorktreePathsEqual(physicalTarget, join(physicalRoot, relative(listedRoot, listedPath)))
  ) {
    throw new Error(`Moved recycle checkout at ${targetPath} did not preserve original identity.`)
  }
  const resolvedAdmin = await realpath(resolve(listedPath, gitDirectory.stdout.trim()))
  if (!areWorktreePathsEqual(resolvedAdmin, previous.admin)) {
    throw new Error(`Moved recycle checkout at ${targetPath} points to a different Git admin dir.`)
  }
  const gitdirBacklink = (
    await readFile(toHostFilesystemPath(join(previous.admin, 'gitdir')), 'utf8')
  ).trimEnd()
  const linkedMarker = isAbsolute(gitdirBacklink)
    ? gitdirBacklink
    : resolve(previous.admin, gitdirBacklink)
  if (!areWorktreePathsEqual(await realpath(linkedMarker), join(physicalTarget, '.git'))) {
    throw new Error(`Git administration backlink does not point to ${targetPath}.`)
  }
  const movedCheckout: RecycleCheckout = {
    path: listedPath,
    physicalPath: physicalTarget,
    identity: entry.identity,
    rootIdentity: root.identity,
    admin: previous.admin,
    adminIdentity: admin.identity,
    marker: marker.identity,
    createdAt: previous.createdAt
  }
  if (!(await recycleLockMatches(movedCheckout, expectedLockReason))) {
    throw new Error(`Moved recycle checkout at ${targetPath} lost its recycle Git lock.`)
  }
  return movedCheckout
}
