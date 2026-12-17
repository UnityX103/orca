import { runProcess } from '@orca/process-host'
import { isOrcaYamlFieldWithinLimit } from '../../../shared/workspace-setup/orca-yaml-file-limit'
import type { Repo } from '../../../shared/repository/repo-types'
import type {
  WorktreeRecycleRuleSource,
  WorktreeRecycleSettings
} from '../../../shared/worktree/recycle/worktree-recycle-types'
import { hashOrcaHookTrustContent } from '../../workspace-hooks/created-worktree-setup-trust'
import { loadHooksAsync } from '../../workspace-hooks/hooks'
import {
  buildPosixRunnerScript,
  buildWindowsRunnerScript
} from '../../workspace-hooks/setup-runner-script-text'
import { getSetupEnvVars } from '../../workspace-hooks/setup-hook-env-vars'
import { resolveGitBashPathAsync } from '../../pty/shell-startup/git-bash'
import { scriptDeclaresPosixShell } from '../../../shared/workspace-setup/setup-script-shebang'
import { promptGuardShellEnv } from '../../git/command-runner/git-environment/git-process-env'
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  foldManifest,
  parseDeclaredRecyclePaths,
  parseRecycleManifest,
  type RecycleManifest
} from './worktree-recycle-path-rules'

export function validateRecycleSettings(settings: WorktreeRecycleSettings): void {
  if (
    !Number.isSafeInteger(settings.idleLimit) ||
    settings.idleLimit < 0 ||
    typeof settings.ruleScript !== 'string' ||
    !isOrcaYamlFieldWithinLimit(settings.ruleScript) ||
    typeof settings.enabled !== 'boolean' ||
    (settings.cleanupOrder !== 'oldest' && settings.cleanupOrder !== 'newest')
  ) {
    throw new Error(
      'The idle limit must be a non-negative integer and the recycle script must fit the script size limit.'
    )
  }
  if (settings.paths !== undefined) {
    parseDeclaredRecyclePaths(settings.paths)
  }
}

export async function resolveRecycleRule(
  repo: Repo,
  includePaths = true
): Promise<WorktreeRecycleRuleSource | null> {
  if (includePaths && repo.worktreeRecycle?.paths !== undefined) {
    const paths = parseDeclaredRecyclePaths(repo.worktreeRecycle.paths)
    return {
      source: 'paths',
      paths,
      hash: hashOrcaHookTrustContent(`paths\0${JSON.stringify(paths)}`)
    }
  }
  const local = repo.worktreeRecycle?.ruleScript?.trim()
  if (local) {
    if (!isOrcaYamlFieldWithinLimit(local)) {
      throw new Error('The local recycle script exceeds the script size limit.')
    }
    return { source: 'local', script: local, hash: hashOrcaHookTrustContent(`local\0${local}`) }
  }
  if (repo.hookSettings?.commandSourcePolicy === 'local-only') {
    return null
  }
  const script = (await loadHooksAsync(repo.path))?.scripts.recycle
  return script ? { source: 'yaml', script, hash: hashOrcaHookTrustContent(script) } : null
}

export function assertRecycleRuleApproved(
  repo: Repo,
  rule: WorktreeRecycleRuleSource,
  approvedRuleHash?: string
): void {
  if (
    rule.source === 'yaml' &&
    (rule.hash !== repo.worktreeRecycleApprovedRuleHash ||
      (approvedRuleHash !== undefined && rule.hash !== approvedRuleHash))
  ) {
    throw new Error('The current shared recycle script requires its own content approval.')
  }
}

export async function runRecycleRule(args: {
  repo: Repo
  worktreePath: string
  baseRef: string
  baseCommit: string
  branch: string
  approvedRuleHash?: string
  expectedRuleHash?: string
  profileDirectory: string
}): Promise<RecycleManifest> {
  const rule = await resolveRecycleRule(args.repo)
  if (!rule) {
    throw new Error('Configure recycling paths or a recycle script for this project first.')
  }
  if (args.expectedRuleHash !== undefined && rule.hash !== args.expectedRuleHash) {
    throw new Error('The recycle rule changed. Review it again.')
  }
  if (rule.source === 'paths') {
    return { ...foldManifest(rule.paths), declared: true }
  }
  assertRecycleRuleApproved(args.repo, rule, args.approvedRuleHash)

  const windows = process.platform === 'win32'
  const posix = !windows || scriptDeclaresPosixShell(rule.script)
  const shell = windows && posix ? await resolveGitBashPathAsync() : 'bash'
  if (posix && !shell) {
    throw new Error('This recycle script requires Git Bash on the execution host.')
  }
  const runnerDirectory = await mkdtemp(join(args.profileDirectory, 'recycle-rule-'))
  const runner = join(runnerDirectory, posix ? 'rule.sh' : 'rule.cmd')
  try {
    await writeFile(
      runner,
      (posix ? buildPosixRunnerScript : buildWindowsRunnerScript)(rule.script),
      {
        flag: 'wx',
        mode: 0o600
      }
    )
    const result = await runProcess({
      program: posix && shell ? shell : runner,
      args: posix ? [runner] : [],
      cwd: args.repo.path,
      env: promptGuardShellEnv({
        ...process.env,
        ...getSetupEnvVars(args.repo, args.worktreePath),
        ORCA_WORKSPACE_RECYCLE_PHASE: 'recycle',
        ORCA_WORKTREE_BRANCH: args.branch,
        ORCA_WORKTREE_BASE_REF: args.baseRef,
        ORCA_WORKTREE_BASE_COMMIT: args.baseCommit
      }),
      timeoutMs: 30_000,
      maxOutputBytes: 256 * 1024,
      killOnOutputLimit: true,
      detached: !windows,
      terminationBarrier: windows ? true : 'wait-for-posix-group'
    })
    if (result.timedOut || result.outputTruncated || result.code !== 0) {
      const reason = result.timedOut
        ? 'timed out'
        : result.outputTruncated
          ? 'exceeded its output limit'
          : `failed (exit ${result.code ?? 'unknown'})`
      throw new Error(`The recycle script ${reason}. ${result.stderr.trim().slice(0, 1000)}`.trim())
    }
    return parseRecycleManifest(result.stdout)
  } finally {
    await unlink(runner).catch(() => undefined)
    await rmdir(runnerDirectory).catch(() => undefined)
  }
}
