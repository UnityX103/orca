import { lstat, readFile, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { parseGitdirMarkerPayload } from '../../../shared/git/metadata/gitdir-marker-payload'
import type { ExternalRecycleStableProof } from '../../../shared/worktree/meta-types'
import { toHostFilesystemPath } from '../../filesystem/host-tree-removal'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { containsPath, getPathOps } from '../removal/worktree-removal-home-guard'
import { inspectRemovableWorktreeLock } from './removable-pool-lock'
import { recycleGit } from './worktree-recycle-git'

export type RemovablePinnedCheckout = {
  path: string
  physicalPath: string
  rootFileId: string
  rootBirthNs: string
  admin: string
  createdAt: number
  stableProof: ExternalRecycleStableProof
  /** Volatile in-memory device id for the current mount epoch; never persisted. */
  currentDev: bigint
}

async function readRegularDotGitFile(
  checkoutPath: string
): Promise<{ gitdirTarget: string; markerIdentity: string }> {
  const dotGitPath = toHostFilesystemPath(join(checkoutPath, '.git'))
  const entry = await lstat(dotGitPath, { bigint: true })
  if (entry.isSymbolicLink() || !entry.isFile() || entry.ino <= 0n) {
    throw new Error(`Expected a regular .git file at ${checkoutPath}.`)
  }
  const raw = await readFile(dotGitPath, 'utf8')
  const gitdirTarget = parseGitdirMarkerPayload(raw)
  if (!gitdirTarget) {
    throw new Error(`Malformed .git gitdir marker at ${checkoutPath}.`)
  }
  return { gitdirTarget, markerIdentity: `${gitdirTarget}#${entry.ino}` }
}

async function verifyBidirectionalRemovableGitLink(args: {
  repoPath: string
  checkoutPath: string
  physicalCheckoutPath: string
}): Promise<{ admin: string; marker: string }> {
  const { gitdirTarget, markerIdentity } = await readRegularDotGitFile(args.checkoutPath)
  // Resolve relative `.git` gitdir strictly against the checkout directory, never process cwd.
  const resolvedAdmin = isAbsolute(gitdirTarget)
    ? gitdirTarget
    : resolve(args.physicalCheckoutPath, gitdirTarget)
  const commonOutput = await recycleGit(args.repoPath, ['rev-parse', '--git-common-dir'])
  const common = await realpath(resolve(args.repoPath, commonOutput.stdout.trim()))
  const worktreesDir = join(common, 'worktrees')
  const physicalAdmin = await realpath(resolvedAdmin)
  if (!areWorktreePathsEqual(dirname(physicalAdmin), worktreesDir)) {
    throw new Error(
      'Removable checkout does not have a registered Git admin under common/worktrees.'
    )
  }
  const backlinkPath = toHostFilesystemPath(join(physicalAdmin, 'gitdir'))
  const backlinkStat = await lstat(backlinkPath, { bigint: true })
  if (backlinkStat.isSymbolicLink() || !backlinkStat.isFile()) {
    throw new Error('Removable checkout admin gitdir backlink must be a regular file.')
  }
  const backlinkRaw = (await readFile(backlinkPath, 'utf8')).trimEnd()
  if (!backlinkRaw) {
    throw new Error('Removable checkout admin gitdir backlink is empty.')
  }
  // Resolve relative backlink strictly against the admin directory, never process cwd.
  const linkedMarker = isAbsolute(backlinkRaw) ? backlinkRaw : resolve(physicalAdmin, backlinkRaw)
  const resolvedBacklinkMarker = await realpath(linkedMarker)
  if (!areWorktreePathsEqual(resolvedBacklinkMarker, join(args.physicalCheckoutPath, '.git'))) {
    throw new Error('Removable checkout admin gitdir backlink points to a different checkout.')
  }
  return { admin: physicalAdmin, marker: markerIdentity }
}

/**
 * Pin a checkout on a mounted removable APFS volume.
 * Allows main repo and external checkout on different devices (`dev`), while enforcing
 * `rootPath.dev === checkout.dev`, regular `.git`, bidirectional relative/absolute links,
 * common/worktrees admin containment, and the permanent `orca:removable:` lock.
 */
export async function pinRemovableRecycleCheckout(args: {
  repoPath: string
  rootPath: string
  checkoutPath: string
  expectedLockReason: string
}): Promise<{
  checkout: RemovablePinnedCheckout
  git: Awaited<ReturnType<typeof readWorktreeList>>[number]
}> {
  const [listing, physicalRoot, physicalCheckout] = await Promise.all([
    readWorktreeList(args.repoPath),
    realpath(args.rootPath),
    realpath(args.checkoutPath)
  ])
  const listed = listing.find((row) => areWorktreePathsEqual(row.path, physicalCheckout))
  if (!listed || listed.isMainWorktree || listed.isBare) {
    throw new Error(`Removable checkout is not a registered linked worktree: ${args.checkoutPath}`)
  }
  const ops = getPathOps(physicalRoot, physicalCheckout)
  if (
    !containsPath(physicalRoot, physicalCheckout, ops) ||
    areWorktreePathsEqual(physicalRoot, physicalCheckout)
  ) {
    throw new Error('Removable checkout is outside the bound external pool root.')
  }

  const [rootStat, checkoutStat] = await Promise.all([
    lstat(toHostFilesystemPath(physicalRoot), { bigint: true }),
    lstat(toHostFilesystemPath(physicalCheckout), { bigint: true })
  ])
  if (
    rootStat.isSymbolicLink() ||
    !rootStat.isDirectory() ||
    checkoutStat.isSymbolicLink() ||
    !checkoutStat.isDirectory() ||
    rootStat.ino <= 0n ||
    checkoutStat.ino <= 0n
  ) {
    throw new Error('Removable pool root or checkout directory could not be verified.')
  }
  if (rootStat.dev !== checkoutStat.dev) {
    throw new Error(
      'Removable checkout must reside on the same mounted volume as the external pool root.'
    )
  }

  const { admin, marker } = await verifyBidirectionalRemovableGitLink({
    repoPath: args.repoPath,
    checkoutPath: physicalCheckout,
    physicalCheckoutPath: physicalCheckout
  })
  const lock = await inspectRemovableWorktreeLock(admin, args.expectedLockReason)
  if (lock.status !== 'owned') {
    throw new Error(
      `Removable checkout lock verification failed (${lock.status}) for ${physicalCheckout}.`
    )
  }

  const adminLstat = await lstat(toHostFilesystemPath(admin), { bigint: true })
  return {
    git: listed,
    checkout: {
      path: listed.path,
      physicalPath: physicalCheckout,
      rootFileId: String(rootStat.ino),
      rootBirthNs: String(rootStat.birthtimeNs),
      admin,
      createdAt: Number(checkoutStat.birthtimeMs),
      currentDev: checkoutStat.dev,
      stableProof: {
        checkoutIno: String(checkoutStat.ino),
        checkoutBirthNs: String(checkoutStat.birthtimeNs),
        adminIno: String(adminLstat.ino),
        adminBirthNs: String(adminLstat.birthtimeNs),
        marker,
        lockReason: args.expectedLockReason
      }
    }
  }
}

export type VerifyRemovableRecycleCheckoutArgs = {
  repoPath: string
  rootPath: string
  checkoutPath: string
  adminPath: string
  volumeUuid: string
  expectedVolumeUuid: string
  ownerToken: string
  expectedOwnerToken: string
  expectedRootFileId: string
  expectedRootBirthNs: string
  expectedProof: ExternalRecycleStableProof
  expectedGit: {
    branch?: string
    detached?: boolean
    allowedHeads?: readonly string[]
  }
  mountEpoch: number
  previousDevSnapshot?: bigint
}

/**
 * Cross-remount stable identity verification: proves the same physical object using
 * root/checkout/admin inode + birthNs, regular `.git` marker, volume UUID, owner token,
 * permanent lock reason, and Git branch/HEAD expectations BEFORE refreshing the ephemeral
 * per-mount `dev` snapshot.
 */
export async function verifyRemovableRecycleCheckout(
  args: VerifyRemovableRecycleCheckoutArgs
): Promise<{
  mountEpoch: number
  dev: bigint
  devChanged: boolean
  head: string
  branch: string
}> {
  if (args.volumeUuid.toUpperCase() !== args.expectedVolumeUuid.toUpperCase()) {
    throw new Error('Removable volume UUID does not match the bound checkout.')
  }
  if (!args.ownerToken || args.ownerToken !== args.expectedOwnerToken) {
    throw new Error('Removable pool owner token mismatch.')
  }

  const [physicalRoot, physicalCheckout, rootStat, checkoutStat, adminStat] = await Promise.all([
    realpath(args.rootPath),
    realpath(args.checkoutPath),
    lstat(toHostFilesystemPath(args.rootPath), { bigint: true }),
    lstat(toHostFilesystemPath(args.checkoutPath), { bigint: true }),
    lstat(toHostFilesystemPath(args.adminPath), { bigint: true })
  ])
  if (
    rootStat.isSymbolicLink() ||
    !rootStat.isDirectory() ||
    checkoutStat.isSymbolicLink() ||
    !checkoutStat.isDirectory() ||
    adminStat.isSymbolicLink() ||
    !adminStat.isDirectory()
  ) {
    throw new Error('Removable checkout directory or admin directory is invalid.')
  }
  if (rootStat.dev !== checkoutStat.dev) {
    throw new Error('Removable checkout dev does not match its bound external pool root dev.')
  }
  if (
    String(rootStat.ino) !== args.expectedRootFileId ||
    String(rootStat.birthtimeNs) !== args.expectedRootBirthNs
  ) {
    throw new Error('Removable pool root inode/birthNs no longer matches the bound volume.')
  }
  if (
    String(checkoutStat.ino) !== args.expectedProof.checkoutIno ||
    String(checkoutStat.birthtimeNs) !== args.expectedProof.checkoutBirthNs
  ) {
    throw new Error('Removable checkout inode/birthNs changed; refusing to accept replaced path.')
  }
  if (
    String(adminStat.ino) !== args.expectedProof.adminIno ||
    String(adminStat.birthtimeNs) !== args.expectedProof.adminBirthNs
  ) {
    throw new Error('Removable checkout admin directory inode/birthNs changed.')
  }

  const ops = getPathOps(physicalRoot, physicalCheckout)
  if (
    !containsPath(physicalRoot, physicalCheckout, ops) ||
    areWorktreePathsEqual(physicalRoot, physicalCheckout)
  ) {
    throw new Error('Removable checkout escaped the bound external pool root.')
  }

  const link = await verifyBidirectionalRemovableGitLink({
    repoPath: args.repoPath,
    checkoutPath: physicalCheckout,
    physicalCheckoutPath: physicalCheckout
  })
  if (
    !areWorktreePathsEqual(link.admin, await realpath(args.adminPath)) ||
    link.marker !== args.expectedProof.marker
  ) {
    throw new Error('Removable checkout .git marker or admin linkage changed.')
  }

  const lock = await inspectRemovableWorktreeLock(link.admin, args.expectedProof.lockReason)
  if (lock.status !== 'owned') {
    throw new Error(`Removable checkout lock changed (${lock.status}); isolating slot.`)
  }

  const worktrees = await readWorktreeList(args.repoPath)
  const listed = worktrees.find((row) => areWorktreePathsEqual(row.path, physicalCheckout))
  if (!listed || listed.isMainWorktree || listed.isBare) {
    throw new Error('Removable checkout is no longer registered in Git worktree list.')
  }
  if (args.expectedGit.detached && listed.branch) {
    throw new Error(`Expected detached removable slot, found branch ${listed.branch}.`)
  }
  if (args.expectedGit.branch && listed.branch !== args.expectedGit.branch) {
    throw new Error(
      `Expected removable checkout branch ${args.expectedGit.branch}, found ${listed.branch || '(detached)'}.`
    )
  }
  if (
    args.expectedGit.allowedHeads &&
    args.expectedGit.allowedHeads.length > 0 &&
    !args.expectedGit.allowedHeads.includes(listed.head)
  ) {
    throw new Error(`Unexpected removable checkout HEAD ${listed.head}.`)
  }

  return {
    mountEpoch: args.mountEpoch,
    dev: checkoutStat.dev,
    devChanged:
      args.previousDevSnapshot !== undefined && args.previousDevSnapshot !== checkoutStat.dev,
    head: listed.head,
    branch: listed.branch
  }
}
