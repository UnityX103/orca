import type { MobileFileMedia } from '../media/mobile-file-media'
import {
  FileShareRefusedError,
  type FileSaveDestination,
  type FileSharer,
  type FileShareTarget
} from '../../platform/file-sharing/file-sharer-contract'

export type RefreshFileSaveTarget = () => Promise<FileShareTarget | null>

export function fileMediaShareTarget(media: MobileFileMedia): FileShareTarget {
  return media.source === 'terminalArtifact'
    ? {
        worktreeId: media.artifact.worktreeId,
        absolutePath: media.artifact.absolutePath,
        grantId: media.artifact.grantId
      }
    : { worktreeId: media.worktreeId, relativePath: media.relativePath }
}

function hasFreshGrant(
  previous: FileShareTarget,
  next: FileShareTarget | null
): next is FileShareTarget {
  return (
    next !== null && 'grantId' in previous && 'grantId' in next && next.grantId !== previous.grantId
  )
}

/** Retries a terminal-artifact save once with a refreshed grant when an expired grant fails the first attempt. */
export async function runFileSaveWithGrantRetry(
  sharer: FileSharer,
  target: FileShareTarget,
  isCurrent: () => boolean,
  refreshTarget?: RefreshFileSaveTarget
): Promise<FileSaveDestination> {
  const invoke = (current: FileShareTarget): Promise<FileSaveDestination> =>
    sharer.save ? sharer.save(current) : sharer.share(current).then(() => 'sheet')
  try {
    return await invoke(target)
  } catch (error) {
    if (
      error instanceof FileShareRefusedError ||
      !refreshTarget ||
      !isCurrent() ||
      !('grantId' in target)
    ) {
      throw error
    }
    const refreshed = await refreshTarget().catch(() => null)
    if (!isCurrent() || !hasFreshGrant(target, refreshed)) {
      throw error
    }
    return await invoke(refreshed)
  }
}
