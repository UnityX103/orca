import {
  isWindowsAbsolutePathLike,
  relativePathInsideRoot
} from '../../../../../shared/file-access/cross-platform-path'

// `<host state dir>/chat-scratch/<32 hex>/<file>`, as spelled by the link.
const CHAT_SCRATCH_FILE = /^(.+?[\\/]chat-scratch[\\/][0-9a-f]{32})[\\/].+$/

export type ChatScratchFileAddress = {
  /** The chat's folder as spelled by the link. */
  root: string
  worktreeSelector: `path:${string}`
  relativePath: string
}

/** How a host addresses a file in a chat's scratch folder, which no workspace row contains. */
export function chatScratchFileAddress(absolutePath: string): ChatScratchFileAddress | null {
  const root = CHAT_SCRATCH_FILE.exec(absolutePath)?.[1]
  const relativePath = root ? relativePathInsideRoot(root, absolutePath) : null
  if (!root || !relativePath) {
    return null
  }
  // The host compares the selector's parent to its native scratch directory.
  const selectorRoot = isWindowsAbsolutePathLike(root) ? root.replaceAll('/', '\\') : root
  return { root, worktreeSelector: `path:${selectorRoot}`, relativePath }
}
