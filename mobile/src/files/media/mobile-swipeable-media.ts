import { compareDirEntries } from '../../../../src/shared/file-listing/file-name-sort'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import type { DirectoryRead } from '../explorer/mobile-file-explorer-operations'
import type { MobileDirEntry } from '../explorer/file-tree'
import { classifyMobileArtifact } from '../preview/mobile-artifact-kind'
import { playableMobileFileMediaMime } from './mobile-file-media'

export type MobileWorktreeMediaSibling = {
  relativePath: string
  name: string
}

export type MobileMediaSiblingNavigation<T> = {
  items: readonly T[]
  index: number
  previous: T | null
  next: T | null
}

/** Images and videos that support left/right swipe switching in mobile preview surfaces. */
export function isSwipeableMobileMediaPath(path: string): boolean {
  if (!path) {
    return false
  }
  if (classifyMobileArtifact(path) === 'image') {
    return true
  }
  const mediaMime = playableMobileFileMediaMime(path)
  return mediaMime !== null && mediaMime.startsWith('video/')
}

export function parentRelativePathOf(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  const slash = normalized.lastIndexOf('/')
  return slash === -1 ? '' : normalized.slice(0, slash)
}

function joinRelativePath(parentDir: string, name: string): string {
  return parentDir ? `${parentDir}/${name}` : name
}

function entriesForDirectory(
  read: DirectoryRead | undefined,
  parentDir: string
): readonly MobileDirEntry[] {
  if (!read) {
    return []
  }
  if (read.kind === 'directory') {
    return read.entries
  }
  return read.cache[parentDir]?.entries ?? []
}

/** Ordered sibling images and videos in the same directory as `activeRelativePath`. */
export function resolveWorktreeMediaSiblings(
  read: DirectoryRead | undefined,
  parentDir: string,
  activeRelativePath: string
): MobileMediaSiblingNavigation<MobileWorktreeMediaSibling> {
  const entries = entriesForDirectory(read, parentDir)
  if (entries.length === 0) {
    return { items: [], index: -1, previous: null, next: null }
  }
  const normalizedActive = activeRelativePath.replace(/\\/g, '/')
  const mediaEntries = entries
    .filter((entry) => !entry.isDirectory && isSwipeableMobileMediaPath(entry.name))
    .slice()
    .sort(compareDirEntries)
  const items: MobileWorktreeMediaSibling[] = mediaEntries.map((entry) => ({
    relativePath: joinRelativePath(parentDir, entry.name),
    name: entry.name
  }))
  const index = items.findIndex((item) => item.relativePath === normalizedActive)
  if (index === -1) {
    return { items: [], index: -1, previous: null, next: null }
  }
  return {
    items,
    index,
    previous: index > 0 ? items[index - 1]! : null,
    next: index < items.length - 1 ? items[index + 1]! : null
  }
}

/** Ordered open image/video file tabs in the current mobile session. */
export function resolveSessionMediaTabSiblings(
  tabs: readonly MobileSessionTab[],
  activeTabId: string | null
): MobileMediaSiblingNavigation<MobileSessionTab> {
  if (!activeTabId) {
    return { items: [], index: -1, previous: null, next: null }
  }
  const items = tabs.filter(
    (tab) => tab.type === 'file' && isSwipeableMobileMediaPath(tab.relativePath)
  )
  const index = items.findIndex((tab) => tab.id === activeTabId)
  if (index === -1) {
    return { items: [], index: -1, previous: null, next: null }
  }
  return {
    items,
    index,
    previous: index > 0 ? items[index - 1]! : null,
    next: index < items.length - 1 ? items[index + 1]! : null
  }
}
