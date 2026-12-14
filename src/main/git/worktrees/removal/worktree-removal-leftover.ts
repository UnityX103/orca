import { lstat } from 'node:fs/promises'
import { removeUnregisteredHostCheckout } from '../../../filesystem/host-tree-removal'
import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'
import { type RemoveWorktreeOptions, getErrorCode } from '../worktree-operation-options'

// Git can exit 0 leaving the emptied checkout directory; finish that accepted delete.
export async function removeCheckoutLeftByGit(
  worktreePath: string,
  options: RemoveWorktreeOptions,
  expectedRoot?: string
): Promise<void> {
  // WSL-owned checkouts must be removed inside the distro.
  if (options.wslDistro || parseWslPath(worktreePath)) {
    return
  }
  try {
    await lstat(worktreePath)
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      return
    }
    throw error
  }
  // Git removed the accepted checkout; a different root inode means a recreated folder, while the same inode is a leftover.
  // Defer process inspection until after runUnderWorktreeDeleteLimit releases the deletion slot.
  await removeUnregisteredHostCheckout(worktreePath, options.checkoutDeleteSignal, {
    forbidAnyMarker: true,
    requireMarker: true,
    identifyBlockingProcesses: false,
    ...(expectedRoot ? { expectedRoot } : {})
  })
}
