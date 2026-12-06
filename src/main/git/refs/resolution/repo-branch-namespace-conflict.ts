import { WorktreeCreateCollisionError } from '../../../../shared/new-workspace/worktree-create-collision'
import { resolveConfiguredRemoteBranchName } from '../snapshot/branch-ref-snapshot-data'
import { isSafeGitRefName } from '../../../../shared/git/status/git-status-upstream-ref'
import type { ExactRefProbeExec, ExactRefProbeExecOptions } from './exact-ref-probe'

export class BranchNamespaceConflictError extends WorktreeCreateCollisionError {}

export function runGitBranchProbe(
  exec: ExactRefProbeExec,
  args: string[],
  options: ExactRefProbeExecOptions
): Promise<{ stdout: string }> {
  return options.maxBuffer === undefined && options.timeoutMs === undefined
    ? exec(args)
    : exec(args, options)
}

export async function getNamespaceConflictKind(
  exec: ExactRefProbeExec,
  branchName: string,
  remoteNames: readonly string[],
  remoteConflictRefs: readonly string[],
  options: ExactRefProbeExecOptions
): Promise<'local' | 'remote' | null> {
  const ref = `refs/heads/${branchName}`
  // Git's case-insensitive patterns miss Unicode aliases accepted by ref filesystems.
  // A remote `foo/bar` rejects a pushed `foo`, so remote descendants are listed too.
  const { stdout } = await runGitBranchProbe(
    exec,
    [
      'for-each-ref',
      '--format=%(refname)',
      'refs/heads/',
      ...remoteConflictRefs.map((remoteRef) => `${remoteRef}/`)
    ],
    options
  )
  const foldedRef = foldGitRefNameCase(ref)
  let hasRemoteDescendant = false
  for (const existingRef of stdout.split(/\r?\n/).filter(Boolean)) {
    if (existingRef.startsWith('refs/remotes/')) {
      // Overlapping remote names can list another remote's branch; resolve before matching.
      const remoteBranch = resolveConfiguredRemoteBranchName(existingRef, remoteNames)
      hasRemoteDescendant ||= remoteBranch?.startsWith(`${branchName}/`) === true
      continue
    }
    if (!existingRef.startsWith('refs/heads/') || !isSafeGitRefName(existingRef)) {
      throw new Error('Cannot verify branch-name case conflicts.')
    }
    const foldedExistingRef = foldGitRefNameCase(existingRef)
    if (foldedRef.startsWith(`${foldedExistingRef}/`)) {
      throw new BranchNamespaceConflictError(
        `Branch "${ref.slice('refs/heads/'.length)}" is blocked by existing branch "${existingRef.slice('refs/heads/'.length)}". Pick a different branch name.`
      )
    }
    if (foldedExistingRef === foldedRef || foldedExistingRef.startsWith(`${foldedRef}/`)) {
      return 'local'
    }
  }
  return hasRemoteDescendant ? 'remote' : null
}

export function foldGitRefNameCase(name: string): string {
  return name.normalize('NFD').toLowerCase().toUpperCase().normalize('NFD')
}
