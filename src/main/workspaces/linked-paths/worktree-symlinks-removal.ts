import { lstat, unlink } from 'node:fs/promises'
import { resolve } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import { getSafeRelativePath } from '../../git/worktrees/content-paths/worktree-symlink-detection'
import { realpathAcrossWslDriveMount } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import { resolveContainedTargetParent } from './worktree-target-containment'

export function worktreeSymlinkTypeCandidates(
  platform: NodeJS.Platform,
  sourceIsDirectory: boolean
): ('junction' | 'dir' | 'file')[] {
  if (!sourceIsDirectory) {
    return ['file']
  }
  return platform === 'win32' ? ['junction', 'dir'] : ['dir']
}

/** Unlinks configured symlinks before Git removal, so they do not look untracked; regular files stay. */
export async function removeWorktreeLinkedPaths(
  worktreePath: string,
  paths: readonly string[]
): Promise<void> {
  const canonicalWorktreeRoot = await realpathAcrossWslDriveMount(worktreePath)
    .then((p) => resolve(p))
    .catch(() => null)
  if (!canonicalWorktreeRoot) {
    return
  }
  for (const rawPath of paths) {
    const safePath = getSafeRelativePath(rawPath)
    if (!safePath.safe) {
      continue
    }
    if (
      (await resolveContainedTargetParent(worktreePath, canonicalWorktreeRoot, safePath.rel, {
        requireExisting: true
      })) === null
    ) {
      continue
    }
    const target = resolve(worktreePath, safePath.rel)
    try {
      const s = await lstat(target)
      if (s.isSymbolicLink()) {
        await unlink(target)
      }
    } catch (error) {
      if (!isFileMissing(error)) {
        console.error(`[worktree-symlinks] Failed to remove "${safePath.rel}" (${target}):`, error)
      }
    }
  }
}

/** Unlink configured symlinks before Git removal so shared paths do not look untracked. */
export async function removeWorktreeSymlinks(
  worktreePath: string,
  paths: readonly string[]
): Promise<void> {
  await removeWorktreeLinkedPaths(worktreePath, paths)
}
