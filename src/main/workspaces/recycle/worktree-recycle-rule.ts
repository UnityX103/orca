import { runProcess } from '@orca/process-host'
import { isOrcaYamlFieldWithinLimit } from '../../../shared/workspace-setup/orca-yaml-file-limit'
import type { Repo } from '../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  WORKTREE_RECYCLE_EXTERNAL_LOCK_PREFIX,
  type WorktreeRecycleExternalPoolSettings,
  type WorktreeRecycleRuleSource,
  type WorktreeRecycleSettings
} from '../../../shared/worktree/recycle/worktree-recycle-types'
import { containsPath, getPathOps } from '../removal/worktree-removal-home-guard'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { isAbsolute } from 'node:path'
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

const EXTERNAL_POOL_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const EXTERNAL_VOLUME_UUID_RE = /^[A-Fa-f0-9-]{8,64}$/
const POSITIVE_DECIMAL_RE = /^[1-9]\d*$/
const NON_NEGATIVE_DECIMAL_RE = /^\d+$/

export type ExternalPoolHostValidationContext = {
  platform?: NodeJS.Platform
  repo?: Pick<Repo, 'id' | 'path' | 'kind' | 'connectionId' | 'executionHostId'>
  wslDistro?: string
  commonDirPath?: string
  localFallbackRoot?: string
  /** Optional volume UUIDs of resident paths, if already probed by caller. */
  residentVolumeUuids?: readonly string[]
}

function pathsOverlap(a: string, b: string): boolean {
  const ops = getPathOps(a, b)
  return areWorktreePathsEqual(a, b) || containsPath(a, b, ops) || containsPath(b, a, ops)
}

export function validateExternalPoolSettings(
  externalPool: WorktreeRecycleExternalPoolSettings,
  projectSettings: Pick<WorktreeRecycleSettings, 'enabled' | 'idleLimit'>,
  hostContext?: ExternalPoolHostValidationContext
): void {
  if (
    typeof externalPool.enabled !== 'boolean' ||
    typeof externalPool.poolId !== 'string' ||
    !EXTERNAL_POOL_ID_RE.test(externalPool.poolId) ||
    `${WORKTREE_RECYCLE_EXTERNAL_LOCK_PREFIX}${externalPool.poolId}:`.length >= 110
  ) {
    throw new Error('The external pool ID must be a short ASCII identifier.')
  }
  if (
    typeof externalPool.volumeUuid !== 'string' ||
    !EXTERNAL_VOLUME_UUID_RE.test(externalPool.volumeUuid)
  ) {
    throw new Error('The external pool volume UUID is invalid.')
  }
  if (
    typeof externalPool.mountPath !== 'string' ||
    !isAbsolute(externalPool.mountPath) ||
    typeof externalPool.rootPath !== 'string' ||
    !isAbsolute(externalPool.rootPath)
  ) {
    throw new Error('The external pool mount path and root path must be absolute paths.')
  }
  const mountOps = getPathOps(externalPool.mountPath, externalPool.rootPath)
  if (
    !containsPath(externalPool.mountPath, externalPool.rootPath, mountOps) ||
    areWorktreePathsEqual(externalPool.mountPath, externalPool.rootPath)
  ) {
    throw new Error('The external pool root must be a dedicated subdirectory inside the volume.')
  }
  if (
    typeof externalPool.rootFileId !== 'string' ||
    !POSITIVE_DECIMAL_RE.test(externalPool.rootFileId) ||
    typeof externalPool.rootBirthNs !== 'string' ||
    !NON_NEGATIVE_DECIMAL_RE.test(externalPool.rootBirthNs)
  ) {
    throw new Error('The external pool root file ID and birth timestamp must be decimal strings.')
  }
  if (!Number.isSafeInteger(externalPool.idleLimit) || externalPool.idleLimit < 1) {
    throw new Error('The external pool idle limit must be a positive integer.')
  }
  if (
    externalPool.cleanupOrder !== undefined &&
    externalPool.cleanupOrder !== 'oldest' &&
    externalPool.cleanupOrder !== 'newest'
  ) {
    throw new Error('The external pool cleanup order must be oldest or newest.')
  }

  if (externalPool.enabled) {
    if (!projectSettings.enabled) {
      throw new Error(
        'Enabling the external recycle pool requires project recycling to be enabled.'
      )
    }
    if (!Number.isSafeInteger(projectSettings.idleLimit) || projectSettings.idleLimit < 1) {
      throw new Error(
        'Enabling dual-tier recycling requires positive integer idle limits for both local and external pools.'
      )
    }
  }

  if (!hostContext) {
    return
  }

  const platform = hostContext.platform ?? process.platform
  if (externalPool.enabled && platform !== 'darwin') {
    throw new Error('External APFS recycle pools are supported only on macOS (darwin).')
  }
  if (hostContext.wslDistro) {
    throw new Error('External APFS recycle pools are not supported for WSL repositories.')
  }
  if (hostContext.repo) {
    if (getRepoExecutionHostId(hostContext.repo) !== LOCAL_EXECUTION_HOST_ID) {
      throw new Error('External APFS recycle pools require a local execution host repository.')
    }
    if (isFolderRepo(hostContext.repo)) {
      throw new Error(
        'External APFS recycle pools require a single Git repository, not a folder project.'
      )
    }
  }

  const residentPaths = [
    hostContext.repo?.path,
    hostContext.commonDirPath,
    hostContext.localFallbackRoot
  ].filter(
    (candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0
  )
  for (const residentPath of residentPaths) {
    if (
      pathsOverlap(residentPath, externalPool.mountPath) ||
      pathsOverlap(residentPath, externalPool.rootPath)
    ) {
      throw new Error(
        'The main checkout, common Git directory, and local fallback root must remain on resident storage outside the external volume.'
      )
    }
  }
  if (
    hostContext.residentVolumeUuids?.some(
      (uuid) => uuid.trim().toUpperCase() === externalPool.volumeUuid.toUpperCase()
    )
  ) {
    throw new Error(
      'The main checkout, common Git directory, and local fallback root cannot reside on the target external volume.'
    )
  }
}

export function validateRecycleSettings(
  settings: WorktreeRecycleSettings,
  hostContext?: ExternalPoolHostValidationContext
): void {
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
  if (settings.externalPool !== undefined) {
    validateExternalPoolSettings(settings.externalPool, settings, hostContext)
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
