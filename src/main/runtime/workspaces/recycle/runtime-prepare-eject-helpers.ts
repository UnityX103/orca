import { createHash } from 'node:crypto'
import { runProcess } from '@orca/process-host'
import type {
  PrepareEjectOccupyingProcess,
  PrepareEjectWorkspacePreview
} from '../../../../shared/worktree/recycle/worktree-prepare-eject-types'
import {
  areWorktreePathsEqual,
  isWorktreePathDescendant
} from '../../../git/worktrees/catalog/worktree-path-comparison'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { readOperationInProgress } from '../../../git/source-control/mutations/git-conflict-operation'
import { scanMacPathHolders } from '../../../workspaces/recycle/worktree-recycle-occupancy-probes'
import { normalizeMacRecyclePath } from '../../../workspaces/recycle/worktree-recycle-path-comparison'

const GIT_READONLY_TIMEOUT_MS = 10_000
const DISKUTIL_UNMOUNT_TIMEOUT_MS = 20_000
const DISKUTIL_LIST_TIMEOUT_MS = 10_000

export type ReadonlyGitSnapshot = {
  branch: string
  head: string
  upstream?: string
  aheadCount?: number
  behindCount?: number
  stagedFiles: string[]
  unstagedFiles: string[]
  untrackedFiles: string[]
  ignoredCachePaths: string[]
  conflicted: boolean
  gitOperationInProgress?: string
  gitStatusUnknown: boolean
}

export function isPathInsideMount(targetPath: string | undefined, mountPath: string): boolean {
  if (!targetPath) {
    return false
  }
  return (
    areWorktreePathsEqual(targetPath, mountPath) || isWorktreePathDescendant(targetPath, mountPath)
  )
}

export function computeWorkspaceSnapshotDigest(args: {
  worktreeId: string
  instanceId?: string
  branch: string
  head: string
  pushTarget?: string
  stagedFiles: readonly string[]
  unstagedFiles: readonly string[]
  untrackedFiles: readonly string[]
  conflicted: boolean
  gitOperationInProgress?: string
}): string {
  const hash = createHash('sha256')
  hash.update(
    JSON.stringify([
      args.worktreeId,
      args.instanceId ?? '',
      args.branch,
      args.head,
      args.pushTarget ?? '',
      [...args.stagedFiles].sort(),
      [...args.unstagedFiles].sort(),
      [...args.untrackedFiles].sort(),
      args.conflicted,
      args.gitOperationInProgress ?? ''
    ])
  )
  return hash.digest('hex')
}

function parsePorcelainStatus(output: string): {
  stagedFiles: string[]
  unstagedFiles: string[]
  untrackedFiles: string[]
  ignoredCachePaths: string[]
  conflicted: boolean
} {
  const stagedFiles: string[] = []
  const unstagedFiles: string[] = []
  const untrackedFiles: string[] = []
  const ignoredCachePaths: string[] = []
  let conflicted = false
  for (const rawLine of output.split(/\r?\n/)) {
    if (rawLine.length < 4) {
      continue
    }
    const x = rawLine[0]
    const y = rawLine[1]
    const filePath = rawLine.slice(3)
    if (x === '?' && y === '?') {
      untrackedFiles.push(filePath)
      continue
    }
    if (x === '!' && y === '!') {
      ignoredCachePaths.push(filePath)
      continue
    }
    if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) {
      conflicted = true
    }
    if (x !== ' ') {
      stagedFiles.push(filePath)
    }
    if (y !== ' ') {
      unstagedFiles.push(filePath)
    }
  }
  return { stagedFiles, unstagedFiles, untrackedFiles, ignoredCachePaths, conflicted }
}

/**
 * Inspect Git status strictly read-only with `core.fsmonitor=false` so preview never starts
 * watchers or spawns fsmonitor daemons on the volume being prepared for eject.
 */
export async function inspectWorkspaceGitReadOnly(
  worktreePath: string
): Promise<ReadonlyGitSnapshot> {
  const runGit = (args: string[]) =>
    gitExecFileAsync(['-c', 'core.fsmonitor=false', ...args], {
      cwd: worktreePath,
      timeout: GIT_READONLY_TIMEOUT_MS
    })
  try {
    const [headOut, branchOut, statusOut, op] = await Promise.all([
      runGit(['rev-parse', 'HEAD']),
      runGit(['symbolic-ref', '-q', 'HEAD']).catch(() => ({ stdout: '', stderr: '' })),
      runGit(['status', '--porcelain=v1', '--untracked-files=all', '--ignored=matching']),
      readOperationInProgress(worktreePath).catch(() => null)
    ])
    const head = headOut.stdout.trim()
    const branch = branchOut.stdout.trim()
    const parsed = parsePorcelainStatus(statusOut.stdout)
    const upstream = await runGit(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])
      .then((value) => value.stdout.trim() || undefined)
      .catch(() => undefined)
    let aheadCount: number | undefined
    let behindCount: number | undefined
    if (upstream) {
      const counts = await runGit(['rev-list', '--left-right', '--count', `HEAD...${upstream}`])
        .then((value) => value.stdout.trim())
        .catch(() => '')
      const match = /^(\d+)\s+(\d+)$/.exec(counts)
      if (match) {
        aheadCount = Number(match[1])
        behindCount = Number(match[2])
      }
    }
    return {
      branch,
      head,
      upstream,
      aheadCount,
      behindCount,
      ...parsed,
      gitOperationInProgress: op ?? undefined,
      gitStatusUnknown: false
    }
  } catch {
    return {
      branch: '',
      head: '',
      stagedFiles: [],
      unstagedFiles: [],
      untrackedFiles: [],
      ignoredCachePaths: [],
      conflicted: false,
      gitStatusUnknown: true
    }
  }
}

export async function stopWorktreeFsMonitorBestEffort(worktreePath: string): Promise<void> {
  await gitExecFileAsync(['fsmonitor--daemon', 'stop'], {
    cwd: worktreePath,
    timeout: 5_000
  }).catch(() => undefined)
}

export async function pushBranchNormalNonForce(args: {
  worktreePath: string
  remote: string
  branchRef: string
}): Promise<void> {
  const shortBranch = args.branchRef.replace(/^refs\/heads\//, '')
  if (!shortBranch || shortBranch === 'HEAD') {
    throw new Error('Cannot push from detached HEAD.')
  }
  await gitExecFileAsync(
    ['-c', 'core.fsmonitor=false', 'push', '--', args.remote, `refs/heads/${shortBranch}`],
    {
      cwd: args.worktreePath,
      timeout: 60_000
    }
  )
}

/**
 * Scan the entire mounted volume for open handles/cwds.
 * Any probe error, timeout, or permission boundary reports `unknown: true` — NEVER treats
 * an empty result from a failed probe as safe to eject!
 */
export async function scanWholeVolumeOccupancy(
  mountPath: string,
  platform: NodeJS.Platform = process.platform
): Promise<{ processes: PrepareEjectOccupyingProcess[]; unknown: boolean }> {
  if (platform !== 'darwin') {
    return { processes: [], unknown: true }
  }
  try {
    const normalized = normalizeMacRecyclePath(mountPath)
    const processes = await scanMacPathHolders(mountPath, [normalized])
    const unknown = processes.some((proc) => !Number.isSafeInteger(proc.pid) || proc.pid <= 0)
    return { processes, unknown }
  } catch {
    return { processes: [], unknown: true }
  }
}

/**
 * Non-force macOS unmount (`diskutil unmount <mountPath>`).
 * Strictly forbids `unmount force`.
 */
export async function unmountMacVolumeNonForce(
  mountPath: string
): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const result = await runProcess({
      program: '/usr/sbin/diskutil',
      args: ['unmount', mountPath],
      timeoutMs: DISKUTIL_UNMOUNT_TIMEOUT_MS,
      maxOutputBytes: 512 * 1024,
      killOnOutputLimit: true,
      terminationBarrier: 'wait-for-posix-group'
    })
    if (result.timedOut) {
      return { ok: false, reason: `diskutil unmount timed out for ${mountPath}.` }
    }
    if (result.code !== 0) {
      const detail = result.stderr.trim() || result.stdout.trim() || `exit code ${result.code}`
      return { ok: false, reason: detail }
    }
    return { ok: true }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Distinguish "this APFS volume is unmounted" from "the whole physical disk can be safely unplugged"
 * by checking whether sibling APFS volumes/partitions on the same whole disk remain mounted.
 */
export async function findOtherMountedVolumesOnSameDisk(
  diskIdentifier: string | undefined,
  targetMountPath: string
): Promise<{ otherMountedVolumePaths: string[]; verified: boolean }> {
  if (!diskIdentifier) {
    return { otherMountedVolumePaths: [], verified: false }
  }
  const wholeDiskMatch = /^(disk\d+)/.exec(diskIdentifier.trim())
  if (!wholeDiskMatch) {
    return { otherMountedVolumePaths: [], verified: false }
  }
  const wholeDisk = wholeDiskMatch[1]
  try {
    const result = await runProcess({
      program: '/usr/sbin/diskutil',
      args: ['list', '-plist', wholeDisk],
      timeoutMs: DISKUTIL_LIST_TIMEOUT_MS,
      maxOutputBytes: 1024 * 1024,
      killOnOutputLimit: true,
      terminationBarrier: 'wait-for-posix-group'
    })
    if (result.timedOut || result.outputTruncated || result.code !== 0) {
      return { otherMountedVolumePaths: [], verified: false }
    }
    const mountPoints: string[] = []
    const regex = /<key>MountPoint<\/key>\s*<string>([^<]+)<\/string>/g
    let match: RegExpExecArray | null
    while ((match = regex.exec(result.stdout)) !== null) {
      const mount = match[1]?.trim()
      if (mount && !areWorktreePathsEqual(mount, targetMountPath)) {
        mountPoints.push(mount)
      }
    }
    return { otherMountedVolumePaths: [...new Set(mountPoints)], verified: true }
  } catch {
    return { otherMountedVolumePaths: [], verified: false }
  }
}

export function sanitizeWorkspacePreviewForRpc(
  preview: PrepareEjectWorkspacePreview
): PrepareEjectWorkspacePreview {
  return {
    ...preview,
    occupyingProcesses: preview.occupyingProcesses.map((proc) => ({
      pid: proc.pid,
      name: proc.name.slice(0, 64)
    }))
  }
}
