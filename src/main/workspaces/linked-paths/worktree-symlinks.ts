import { symlink, mkdir, stat, lstat, readlink, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import {
  canCloneWithApfs,
  canCloneWithLinuxReflink,
  defaultApfsCloneDeps,
  sharedDarwinFilesystemCache,
  tryCloneWorktreePathWithApfs,
  tryCloneWorktreePathWithLinuxReflink,
  type ApfsCloneDeps,
  type DarwinFilesystemCache
} from './worktree-apfs-clone'
import {
  createWorktreeCopyBudgetTracker,
  type SkippedWorktreeCopyPath,
  type WorktreeCopyBudget
} from './worktree-include-copy-budget'
import { isDescendantOrEqualExact } from '../../filesystem/local-file-io/filesystem-path-containment'
import { getSafeRelativePath } from '../../git/worktrees/content-paths/worktree-symlink-detection'
import { copyPath } from '#shared/copy-path'
import {
  EMPTY_WORKTREE_INCLUDE_COPY_METRICS,
  type WorktreeIncludeCopyMetrics
} from '../recycle/worktree-recycle-metrics'
import { realpathAcrossWslDriveMount } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import { resolveContainedTargetParent } from './worktree-target-containment'
import { worktreeSymlinkTypeCandidates } from './worktree-symlinks-removal'

type WorktreeLinkedPathOptions = {
  platform?: NodeJS.Platform
  cloneWorktreePath?: (source: string, target: string, sourceIsDirectory: boolean) => Promise<void>
  apfsCloneDeps?: ApfsCloneDeps
  copyBudget?: WorktreeCopyBudget
}

// link prefers APFS clone then symlink; copy requires independent content; share always links so one install serves all worktrees.
type WorktreeMaterializeMode = 'link' | 'copy' | 'share'

async function symlinkWorktreePath(
  source: string,
  target: string,
  sourceIsDirectory: boolean,
  platform: NodeJS.Platform
): Promise<void> {
  await mkdir(dirname(target), { recursive: true })
  // Windows needs an explicit link type; POSIX safely ignores it.
  const candidates = worktreeSymlinkTypeCandidates(platform, sourceIsDirectory)
  for (let index = 0; index < candidates.length; index++) {
    try {
      await symlink(source, target, candidates[index])
      return
    } catch (error) {
      if (index === candidates.length - 1) {
        throw error
      }
    }
  }
}

/** Copies a relative link as written while it stays inside linkRoot; false leaves it to fs.cp. */
async function copyContainedRelativeLink(
  source: string,
  target: string,
  linkRoot: string
): Promise<boolean> {
  if (!(await lstat(source)).isSymbolicLink()) {
    return false
  }
  const linkText = await readlink(source)
  if (
    isAbsolute(linkText) ||
    !isDescendantOrEqualExact(resolve(dirname(target), linkText), linkRoot)
  ) {
    return false
  }
  await symlink(linkText, target)
  return true
}

async function copyWorktreePath(
  source: string,
  target: string,
  linkRoot: string,
  platform: NodeJS.Platform
): Promise<void> {
  await mkdir(dirname(target), { recursive: true })
  await copyPath(source, target, {
    recursive: true,
    // Preserve targets created by racing processes after preflight.
    force: false,
    errorOnExist: false,
    // fs.cp points relative links at the source; Windows needs that to detect the link type.
    filter:
      platform === 'win32'
        ? undefined
        : async (entry, copy) => !(await copyContainedRelativeLink(entry, copy, linkRoot))
  })
}
/** Predicted clone failed and a real-copy fallback would exceed the byte budget. */
class WorktreeCopyBudgetFallbackError extends Error {
  constructor(target: string) {
    super(`APFS clone failed and a real copy of "${target}" would exceed the copy budget`)
    this.name = 'WorktreeCopyBudgetFallbackError'
  }
}

type WorktreeLinkedPathOutcome =
  | 'cloned'
  | 'copied'
  | 'fallback-copied'
  | 'skipped-exists'
  | 'linked'

async function createWorktreeLinkedPath(
  source: string,
  copySource: string,
  target: string,
  sourceIsDirectory: boolean,
  sourceIsSymbolicLink: boolean,
  mode: WorktreeMaterializeMode,
  options: WorktreeLinkedPathOptions,
  apfsFilesystemCache: DarwinFilesystemCache,
  predictedCopyOnWrite: boolean,
  realCopyFallbackAllowed: () => boolean,
  worktreePath: string
): Promise<WorktreeLinkedPathOutcome> {
  let fellBackFromClone = false
  if (
    mode !== 'share' &&
    options.platform === 'darwin' &&
    (!sourceIsSymbolicLink || mode === 'copy')
  ) {
    if (
      await tryCloneWorktreePathWithApfs(
        copySource,
        target,
        sourceIsDirectory,
        options.cloneWorktreePath,
        options.apfsCloneDeps ?? defaultApfsCloneDeps,
        apfsFilesystemCache
      )
    ) {
      return 'cloned'
    }
    fellBackFromClone = true
    // Whenever the probe predicted CoW (skipping byte charges), bill the real-copy fallback even on ApfsCloneUnavailableError.
    if (mode === 'copy' && predictedCopyOnWrite && !realCopyFallbackAllowed()) {
      throw new WorktreeCopyBudgetFallbackError(target)
    }
  }
  if (
    mode === 'copy' &&
    options.platform === 'linux' &&
    !options.cloneWorktreePath &&
    predictedCopyOnWrite
  ) {
    if (await tryCloneWorktreePathWithLinuxReflink(copySource, target, worktreePath)) {
      return 'cloned'
    }
    fellBackFromClone = true
    if (!realCopyFallbackAllowed()) {
      throw new WorktreeCopyBudgetFallbackError(target)
    }
  }
  if (mode === 'copy') {
    await copyWorktreePath(
      copySource,
      target,
      // A dereferenced entry moved, so only links within it still fit.
      sourceIsSymbolicLink ? target : worktreePath,
      options.platform ?? process.platform
    )
    return fellBackFromClone ? 'fallback-copied' : 'copied'
  }
  await symlinkWorktreePath(source, target, sourceIsDirectory, options.platform ?? process.platform)
  return 'linked'
}

/** Probe copy-on-write eligibility without writing, so clone bytes can remain uncharged. */
async function copyIsCopyOnWrite(
  source: string,
  worktreePath: string,
  options: WorktreeLinkedPathOptions,
  apfsFilesystemCache: DarwinFilesystemCache
): Promise<boolean> {
  if (options.platform === 'linux') {
    return !options.cloneWorktreePath && canCloneWithLinuxReflink(source, worktreePath)
  }
  if (options.platform !== 'darwin') {
    return false
  }
  // Injected clones avoid host-dependent filesystem probes in tests.
  return (
    Boolean(options.cloneWorktreePath) ||
    canCloneWithApfs(
      source,
      worktreePath,
      options.apfsCloneDeps ?? defaultApfsCloneDeps,
      apfsFilesystemCache
    )
  )
}

async function materializeWorktreePaths(
  primaryPath: string,
  worktreePath: string,
  paths: readonly string[],
  mode: WorktreeMaterializeMode,
  options: WorktreeLinkedPathOptions = {}
): Promise<{
  skipped: SkippedWorktreeCopyPath[]
  linkedDirectories: string[]
  metrics: WorktreeIncludeCopyMetrics
}> {
  const effectiveOptions = { platform: process.platform, ...options }
  // Reuse the process-wide volume probe cache for default deps; isolate custom test deps.
  const apfsFilesystemCache: DarwinFilesystemCache = options.apfsCloneDeps
    ? new Map()
    : sharedDarwinFilesystemCache
  const copyBudget = createWorktreeCopyBudgetTracker(options.copyBudget)
  const skipped: SkippedWorktreeCopyPath[] = []
  const metrics: WorktreeIncludeCopyMetrics = { ...EMPTY_WORKTREE_INCLUDE_COPY_METRICS }
  const linkedDirectories: string[] = []
  const canonicalWorktreeRoot = await realpathAcrossWslDriveMount(worktreePath)
    .then((p) => resolve(p))
    .catch(() => null)
  if (!canonicalWorktreeRoot) {
    return { skipped, metrics, linkedDirectories }
  }

  for (const rawPath of paths) {
    const safePath = getSafeRelativePath(rawPath, { preserveEdgeSpaces: mode === 'copy' })
    if (!safePath.safe) {
      console.warn(`[worktree-symlinks] Skipping unsafe path "${rawPath}"`)
      continue
    }

    const source = resolve(primaryPath, safePath.rel)
    const target = resolve(worktreePath, safePath.rel)

    let sourceIsDirectory = false
    let sourceIsSymbolicLink = false
    try {
      sourceIsSymbolicLink = (await lstat(source)).isSymbolicLink()
      sourceIsDirectory = (await stat(source)).isDirectory()
    } catch {
      // Missing source is normal on fresh clones; do not leave a dangling link.
      continue
    }

    // lstat preserves even broken preexisting symlinks.
    if (
      await lstat(target).then(
        () => true,
        () => false
      )
    ) {
      continue
    }

    if (
      (await resolveContainedTargetParent(worktreePath, canonicalWorktreeRoot, safePath.rel)) ===
      null
    ) {
      console.warn(
        `[worktree-symlinks] Skipping "${safePath.rel}": parent resolves outside worktree`
      )
      continue
    }

    // Copy-mode entries must own their content; dereference top-level symlinks so edits cannot reach shared targets.
    let copySource = source
    let bytesAreCopied = true
    let measuredBytes = 0
    if (mode === 'copy') {
      try {
        if (sourceIsSymbolicLink) {
          copySource = await realpath(source)
        }
        // Clones incur entry work without byte-copy cost; charge only actual byte-for-byte copying.
        bytesAreCopied = !(await copyIsCopyOnWrite(
          copySource,
          worktreePath,
          effectiveOptions,
          apfsFilesystemCache
        ))
        const verdict = await copyBudget.admit(copySource, { bytesAreCopied })
        if (!verdict.withinBudget) {
          // Refuse before copying: fs.cp cannot cancel mid-copy and would leave partial content.
          skipped.push({ path: safePath.rel, reason: verdict.reason })
          metrics.skippedCount += 1
          console.warn(
            `[worktree-symlinks] Skipping "${safePath.rel}": copy exceeds the worktree copy budget (${verdict.reason})`
          )
          continue
        }
        measuredBytes = verdict.bytes
      } catch (error) {
        metrics.failedCount += 1
        console.error(`[worktree-symlinks] Failed to size "${safePath.rel}" (${source}):`, error)
        continue
      }
    }

    try {
      if (
        (await resolveContainedTargetParent(worktreePath, canonicalWorktreeRoot, safePath.rel, {
          createMissing: true
        })) === null
      ) {
        console.warn(
          `[worktree-symlinks] Skipping "${safePath.rel}": parent resolves outside worktree`
        )
        continue
      }
      const outcome = await createWorktreeLinkedPath(
        source,
        copySource,
        target,
        sourceIsDirectory,
        sourceIsSymbolicLink,
        mode,
        effectiveOptions,
        apfsFilesystemCache,
        !bytesAreCopied,
        () => bytesAreCopied || copyBudget.chargeBytes(measuredBytes),
        worktreePath
      )
      if (mode === 'copy' && outcome === 'cloned') {
        metrics.clonedCount += 1
        metrics.clonedBytes += measuredBytes
      } else if (mode === 'copy' && (outcome === 'copied' || outcome === 'fallback-copied')) {
        metrics.copiedCount += 1
        metrics.copiedBytes += measuredBytes
        if (outcome === 'fallback-copied') {
          metrics.fallbackCopiedCount += 1
          metrics.fallbackCopiedBytes += measuredBytes
        }
      }
      if (outcome === 'linked' && sourceIsDirectory) {
        linkedDirectories.push(safePath.rel)
      }
    } catch (error) {
      if (error instanceof WorktreeCopyBudgetFallbackError) {
        skipped.push({
          path: safePath.rel,
          reason: 'bytes',
          ...(sourceIsDirectory ? { mayBePartial: true } : {})
        })
        if (mode === 'copy') {
          metrics.skippedCount += 1
        }
        console.warn(`[worktree-symlinks] Skipping "${safePath.rel}": ${error.message}`)
        continue
      }
      if (mode === 'copy') {
        metrics.failedCount += 1
      }
      console.error(
        `[worktree-symlinks] Failed to link "${safePath.rel}" (${source} -> ${target}):`,
        error
      )
    }
  }
  return { skipped, metrics, linkedDirectories }
}

type MaterializePathsArgs = [
  primaryPath: string,
  worktreePath: string,
  paths: readonly string[],
  options?: WorktreeLinkedPathOptions
]

export const createWorktreeLinkedPaths = async (...a: MaterializePathsArgs): Promise<string[]> => {
  return (await materializeWorktreePaths(a[0], a[1], a[2], 'link', a[3])).linkedDirectories
}

export const createWorktreeCopiedPaths = async (
  ...a: MaterializePathsArgs
): Promise<SkippedWorktreeCopyPath[]> =>
  (await materializeWorktreePaths(a[0], a[1], a[2], 'copy', a[3])).skipped

export const createWorktreeCopiedPathsWithMetrics = (
  ...a: MaterializePathsArgs
): Promise<{
  skipped: SkippedWorktreeCopyPath[]
  linkedDirectories: string[]
  metrics: WorktreeIncludeCopyMetrics
}> => materializeWorktreePaths(a[0], a[1], a[2], 'copy', a[3])

export const createWorktreeSharedPaths = async (...a: MaterializePathsArgs): Promise<string[]> => {
  return (await materializeWorktreePaths(a[0], a[1], a[2], 'share', a[3])).linkedDirectories
}

export const createWorktreeSymlinks = (
  primaryPath: string,
  worktreePath: string,
  paths: readonly string[]
): Promise<void> =>
  createWorktreeLinkedPaths(primaryPath, worktreePath, paths, { platform: 'linux' }).then(
    () => undefined
  )

export {
  removeWorktreeLinkedPaths,
  removeWorktreeSymlinks,
  worktreeSymlinkTypeCandidates
} from './worktree-symlinks-removal'
