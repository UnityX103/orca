import { lstat, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import {
  WORKTREE_RECYCLE_EXTERNAL_LOCK_PREFIX,
  WORKTREE_RECYCLE_LOCK_PREFIX
} from '../../../shared/worktree/recycle/worktree-recycle-types'
import { toHostFilesystemPath } from '../../filesystem/host-tree-removal'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import { recycleGit } from './worktree-recycle-git'

const SAFE_LOCK_SEGMENT_RE = /^[A-Za-z0-9_-]{1,64}$/
const MAX_REMOVABLE_LOCK_REASON_BYTES = 128

export type ParsedRemovablePoolLockReason = {
  poolId: string
  slotId: string
}

/**
 * Format the permanent ASCII lock reason `orca:removable:<poolId>:<slotId>`.
 * Created once atomically during `git worktree add --lock --reason` and kept across
 * active / idle / pending states without unlocking on publish.
 */
export function formatRemovablePoolLockReason(poolId: string, slotId: string): string {
  if (!SAFE_LOCK_SEGMENT_RE.test(poolId) || !SAFE_LOCK_SEGMENT_RE.test(slotId)) {
    throw new Error('Removable pool lock reason requires safe ASCII poolId and slotId tokens.')
  }
  const reason = `${WORKTREE_RECYCLE_EXTERNAL_LOCK_PREFIX}${poolId}:${slotId}`
  if (Buffer.byteLength(reason, 'utf8') > MAX_REMOVABLE_LOCK_REASON_BYTES) {
    throw new Error('Removable pool lock reason exceeds the 128-byte limit.')
  }
  return reason
}

export function parseRemovablePoolLockReason(
  reason: string | undefined
): ParsedRemovablePoolLockReason | null {
  if (!reason || !reason.startsWith(WORKTREE_RECYCLE_EXTERNAL_LOCK_PREFIX)) {
    return null
  }
  const tail = reason.slice(WORKTREE_RECYCLE_EXTERNAL_LOCK_PREFIX.length)
  const separator = tail.indexOf(':')
  if (separator <= 0 || separator !== tail.lastIndexOf(':')) {
    return null
  }
  const poolId = tail.slice(0, separator)
  const slotId = tail.slice(separator + 1)
  if (!SAFE_LOCK_SEGMENT_RE.test(poolId) || !SAFE_LOCK_SEGMENT_RE.test(slotId)) {
    return null
  }
  return { poolId, slotId }
}

export type RemovableWorktreeLockInspection =
  | { status: 'owned'; reason: string; rawText: string }
  | { status: 'missing' }
  | { status: 'foreign-removable'; reason: string; parsed: ParsedRemovablePoolLockReason | null }
  | { status: 'local-recycle'; reason: string }
  | { status: 'user-locked'; reason: string }
  | { status: 'corrupt'; detail: string }

/**
 * Inspect `admin/locked` strictly without following symlinks and without mutating,
 * stealing, or unlocking unknown/user/missing locks.
 * Compatible with exact Git `worktree add --lock --reason` formatting (single trailing LF or exact bytes).
 */
export async function inspectRemovableWorktreeLock(
  adminDir: string,
  expectedReason: string
): Promise<RemovableWorktreeLockInspection> {
  const lockPath = toHostFilesystemPath(join(adminDir, 'locked'))
  let stat
  try {
    stat = await lstat(lockPath)
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      return { status: 'missing' }
    }
    throw error
  }
  if (stat.isSymbolicLink()) {
    return { status: 'corrupt', detail: 'Lock file is a symbolic link.' }
  }
  if (!stat.isFile()) {
    return { status: 'corrupt', detail: 'Lock path is not a regular file.' }
  }
  if (stat.size > 4096) {
    return { status: 'corrupt', detail: 'Lock file exceeds expected size.' }
  }
  const rawText = await readFile(lockPath, 'utf8')
  if (rawText === `${expectedReason}\n` || rawText === expectedReason) {
    return { status: 'owned', reason: expectedReason, rawText }
  }
  const normalized = rawText.replace(/\r?\n$/, '')
  if (normalized.startsWith(WORKTREE_RECYCLE_EXTERNAL_LOCK_PREFIX)) {
    return {
      status: 'foreign-removable',
      reason: normalized,
      parsed: parseRemovablePoolLockReason(normalized)
    }
  }
  if (normalized.startsWith(WORKTREE_RECYCLE_LOCK_PREFIX)) {
    return { status: 'local-recycle', reason: normalized }
  }
  return { status: 'user-locked', reason: normalized }
}

const lockReasonCapabilityCache = new Map<string, boolean>()

export function clearGitLockReasonCapabilityCacheForTests(): void {
  lockReasonCapabilityCache.clear()
}

/**
 * Verify that host Git natively supports `git worktree add --lock --reason <string>`.
 * Never falls back to an unlocked `add` + separate `lock` window.
 */
export async function assertGitSupportsWorktreeAddLockReason(
  repoPath: string,
  gitRunner: typeof recycleGit = recycleGit
): Promise<void> {
  const cacheKey = process.platform
  const cached = lockReasonCapabilityCache.get(cacheKey)
  if (cached === true) {
    return
  }
  if (cached === false) {
    throw new Error(
      'Host Git does not support atomic `git worktree add --lock --reason`; external APFS pool writes are disabled.'
    )
  }

  let helpOutput = ''
  try {
    const result = await gitRunner(repoPath, ['worktree', 'add', '-h'])
    helpOutput = `${result.stdout}\n${result.stderr}`
  } catch (error) {
    // `git worktree add -h` exits with code 129 while printing usage on stderr/stdout.
    if (error && typeof error === 'object') {
      const stdout = 'stdout' in error && typeof error.stdout === 'string' ? error.stdout : ''
      const stderr = 'stderr' in error && typeof error.stderr === 'string' ? error.stderr : ''
      helpOutput = `${stdout}\n${stderr}`
    }
  }

  const supported = /--lock\b/.test(helpOutput) && /--reason\b/.test(helpOutput)
  lockReasonCapabilityCache.set(cacheKey, supported)
  if (!supported) {
    throw new Error(
      'Host Git does not support atomic `git worktree add --lock --reason`; external APFS pool writes are disabled.'
    )
  }
}

export type AddLockedRemovableWorktreeArgs = {
  repoPath: string
  worktreePath: string
  startPoint: string
  poolId: string
  slotId: string
  branch?: string
  detach?: boolean
  gitRunner?: typeof recycleGit
}

/**
 * Atomically create an external APFS worktree with its permanent `orca:removable:<poolId>:<slotId>` lock.
 */
export async function addLockedRemovableWorktree(
  args: AddLockedRemovableWorktreeArgs
): Promise<{ lockReason: string }> {
  const gitRunner = args.gitRunner ?? recycleGit
  const lockReason = formatRemovablePoolLockReason(args.poolId, args.slotId)
  await assertGitSupportsWorktreeAddLockReason(args.repoPath, gitRunner)

  const gitArgs = ['worktree', 'add', '--lock', '--reason', lockReason]
  if (args.detach) {
    gitArgs.push('--detach')
  } else if (args.branch) {
    gitArgs.push('-b', args.branch)
  }
  gitArgs.push(args.worktreePath, args.startPoint)

  await gitRunner(args.repoPath, gitArgs)
  return { lockReason }
}

/**
 * Narrow managed lock release used ONLY immediately before pinned deletion of a verified
 * external pool checkout. Refuses missing, symlinked, unknown, or foreign/user locks.
 */
export async function releaseExactOwnedRemovableLock(
  adminPath: string,
  expectedReason: string
): Promise<void> {
  const inspection = await inspectRemovableWorktreeLock(adminPath, expectedReason)
  if (inspection.status !== 'owned') {
    throw new Error(
      `Refusing to release removable worktree lock: expected owned "${expectedReason}", got ${inspection.status}.`
    )
  }
  await unlink(join(adminPath, 'locked'))
}
