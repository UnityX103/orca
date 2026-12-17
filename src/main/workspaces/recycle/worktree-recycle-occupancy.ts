import { realpath } from 'node:fs/promises'
import {
  WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
  WorktreeRecycleHostOccupancyError,
  type WorktreeRecycleHostOccupancy,
  type WorktreeRecycleOccupyingProcess,
  type WorktreeRecycleTerminateOccupancyApproval
} from '../../../shared/worktree/recycle/worktree-recycle-occupancy'
import { readOrcaChromiumProcessPids } from '../../pty/process-retirement/orca-chromium-process-pids'
import {
  readProviderProcessIdentity,
  type ProviderProcessIdentityRead
} from '../../provider-process/provider-group-orphan-guard'
import {
  readPosixProcessRow,
  type ProviderProcessRowReader
} from '../../provider-process/provider-process-row-read'
import { normalizeMacRecyclePath } from './worktree-recycle-path-comparison'
import {
  clearWorktreeRecycleOccupancyApprovalsForTest,
  consumeOccupancyApprovalToken,
  getProtectedHostPids,
  isProtectedHostPid,
  isSameVerifiedMacProcess,
  mintOccupancyApprovalToken,
  type RecycleOccupancyApprovalContext,
  type VerifiedOccupyingProcess
} from './worktree-recycle-occupancy-approvals'
import {
  assertMacPathContainsNoMount,
  assertWindowsRecyclePathUnused,
  formatHolderSummary,
  scanMacPathHolders
} from './worktree-recycle-occupancy-probes'

export {
  clearWorktreeRecycleOccupancyApprovalsForTest,
  type RecycleOccupancyApprovalContext
} from './worktree-recycle-occupancy-approvals'

const OCCUPANCY_GRACE_ATTEMPTS = 8
const OCCUPANCY_GRACE_INTERVAL_MS = 300
const IDENTITY_ABSENT_RECHECK_ATTEMPTS = 3
const TERM_WAIT_TIMEOUT_MS = 2_000
const KILL_WAIT_TIMEOUT_MS = 1_000
const TERMINATION_POLL_INTERVAL_MS = 150

export type WorktreeRecycleOccupancyDeps = {
  platform?: NodeJS.Platform
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  scanMacHolders?: (path: string, roots: string[]) => Promise<WorktreeRecycleOccupyingProcess[]>
  assertMacNoMount?: (path: string, roots: string[]) => Promise<void>
  readProcessIdentity?: (pid: number) => Promise<ProviderProcessIdentityRead>
  readProcessRow?: ProviderProcessRowReader
  readOwnChromiumPids?: () => ReadonlySet<number> | null
  signalProcess?: (pid: number, signal: NodeJS.Signals) => void
}

let testDepsOverride: WorktreeRecycleOccupancyDeps | null = null

export function setWorktreeRecycleOccupancyDepsForTest(
  deps: WorktreeRecycleOccupancyDeps | null
): void {
  testDepsOverride = deps
  if (deps === null) {
    clearWorktreeRecycleOccupancyApprovalsForTest()
  }
}

function resolveDeps(): Required<WorktreeRecycleOccupancyDeps> {
  const readRow = testDepsOverride?.readProcessRow ?? readPosixProcessRow
  return {
    platform: testDepsOverride?.platform ?? process.platform,
    now: testDepsOverride?.now ?? (() => Date.now()),
    sleep: testDepsOverride?.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    scanMacHolders: testDepsOverride?.scanMacHolders ?? scanMacPathHolders,
    assertMacNoMount: testDepsOverride?.assertMacNoMount ?? assertMacPathContainsNoMount,
    readProcessIdentity:
      testDepsOverride?.readProcessIdentity ?? ((pid) => readProviderProcessIdentity(pid, readRow)),
    readProcessRow: readRow,
    readOwnChromiumPids: testDepsOverride?.readOwnChromiumPids ?? readOrcaChromiumProcessPids,
    signalProcess:
      testDepsOverride?.signalProcess ??
      ((pid, signal) => {
        process.kill(pid, signal)
      })
  }
}

function isTransientOccupancyError(error: unknown): boolean {
  return (
    error instanceof WorktreeRecycleHostOccupancyError ||
    (error instanceof Error && /still (?:references|holds|has an open file)/.test(error.message))
  )
}

async function resolveMacRoots(path: string): Promise<string[]> {
  return [...new Set([path, await realpath(path)].map(normalizeMacRecyclePath))]
}

export async function assertHostRecycleMountBoundary(path: string): Promise<void> {
  const deps = resolveDeps()
  if (deps.platform === 'darwin') {
    await deps.assertMacNoMount(path, await resolveMacRoots(path))
  }
}

/** Briefly wait for just-slept agent/MCP child processes to release cwd before failing occupancy. */
export async function assertHostRecyclePathUnusedWithGrace(
  path: string,
  approvalContext?: RecycleOccupancyApprovalContext
): Promise<void> {
  const deps = resolveDeps()
  for (let attempt = 0; ; attempt += 1) {
    const isFinal = attempt >= OCCUPANCY_GRACE_ATTEMPTS
    try {
      await assertHostRecyclePathUnusedInternal(path, isFinal ? approvalContext : undefined, deps)
      return
    } catch (error) {
      if (isFinal || !isTransientOccupancyError(error)) {
        throw error
      }
      await deps.sleep(OCCUPANCY_GRACE_INTERVAL_MS)
    }
  }
}

export async function assertHostRecyclePathUnused(path: string): Promise<void> {
  await assertHostRecyclePathUnusedInternal(path, undefined, resolveDeps())
}

async function assertHostRecyclePathUnusedInternal(
  path: string,
  approvalContext: RecycleOccupancyApprovalContext | undefined,
  deps: Required<WorktreeRecycleOccupancyDeps>
): Promise<void> {
  if (deps.platform === 'win32') {
    await assertWindowsRecyclePathUnused(path)
    return
  }
  if (deps.platform === 'darwin') {
    const roots = await resolveMacRoots(path)
    // Verify mount boundaries before occupancy so mount violations never mint a token.
    await deps.assertMacNoMount(path, roots)
    await assertMacPathUnused(path, roots, approvalContext, deps)
  }
}

async function assertMacPathUnused(
  path: string,
  roots: string[],
  approvalContext: RecycleOccupancyApprovalContext | undefined,
  deps: Required<WorktreeRecycleOccupancyDeps>
): Promise<void> {
  for (let recheck = 0; recheck <= IDENTITY_ABSENT_RECHECK_ATTEMPTS; recheck += 1) {
    const holders = await deps.scanMacHolders(path, roots)
    if (holders.length === 0) {
      return
    }
    const message = `A host process still has an open file or working directory in ${path}: ${formatHolderSummary(holders)}.`
    if (!approvalContext) {
      throw new WorktreeRecycleHostOccupancyError(message, {
        kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
        path,
        processes: holders,
        canTerminate: false
      })
    }
    const protectedPids = getProtectedHostPids(deps.readOwnChromiumPids)
    const verified: VerifiedOccupyingProcess[] = []
    let sawAbsent = false
    let canTerminate = protectedPids !== null
    for (const holder of holders) {
      if (isProtectedHostPid(holder.pid, protectedPids)) {
        canTerminate = false
        continue
      }
      const identity = await deps.readProcessIdentity(holder.pid)
      if (identity === 'absent') {
        sawAbsent = true
        break
      }
      if (identity === 'changed' || identity === 'unverifiable') {
        canTerminate = false
        continue
      }
      verified.push({ pid: holder.pid, name: holder.name, identity })
    }
    if (sawAbsent && recheck < IDENTITY_ABSENT_RECHECK_ATTEMPTS) {
      continue
    }
    const mintable = canTerminate && !sawAbsent && verified.length === holders.length
    const data: WorktreeRecycleHostOccupancy = mintable
      ? {
          kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
          path,
          processes: holders,
          canTerminate: true,
          approvalToken: mintOccupancyApprovalToken(approvalContext, verified, deps.now())
        }
      : {
          kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
          path,
          processes: holders,
          canTerminate: false
        }
    throw new WorktreeRecycleHostOccupancyError(message, data)
  }
}

export async function terminateHostRecycleOccupyingProcesses(
  context: RecycleOccupancyApprovalContext,
  approval: WorktreeRecycleTerminateOccupancyApproval
): Promise<void> {
  const deps = resolveDeps()
  if (deps.platform !== 'darwin') {
    throw new Error(
      'Automatic termination of occupying host processes is not supported on this platform. Close them manually and retry.'
    )
  }
  const approved = consumeOccupancyApprovalToken(
    approval.token,
    context,
    approval.processes,
    deps.now()
  )
  const roots = await resolveMacRoots(context.path)
  await deps.assertMacNoMount(context.path, roots)

  const sendVerifiedSignals = async (
    signal: 'SIGTERM' | 'SIGKILL',
    candidates: readonly VerifiedOccupyingProcess[]
  ): Promise<VerifiedOccupyingProcess[]> => {
    const signaled: VerifiedOccupyingProcess[] = []
    for (const target of candidates) {
      // Re-scan occupancy per PID so an earlier signal releasing another PID skips signaling it.
      const liveHolders = await deps.scanMacHolders(context.path, roots)
      const live = liveHolders.find((entry) => entry.pid === target.pid)
      if (!live || live.name !== target.name) {
        continue
      }
      const row = await deps.readProcessRow(target.pid, target.identity.startResolution)
      if (
        !row ||
        row === 'unverifiable' ||
        !isSameVerifiedMacProcess(target.identity, row, deps.now()) ||
        isProtectedHostPid(target.pid, getProtectedHostPids(deps.readOwnChromiumPids))
      ) {
        continue
      }
      try {
        deps.signalProcess(target.pid, signal)
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ESRCH') {
          continue
        }
        const reason = error instanceof Error ? error.message : String(error)
        throw new Error(
          `Could not close ${target.name} (PID ${target.pid}): ${reason}. Close it manually and retry.`
        )
      }
      signaled.push(target)
    }
    return signaled
  }

  const waitUntilReleased = async (
    targets: readonly VerifiedOccupyingProcess[],
    timeoutMs: number
  ): Promise<VerifiedOccupyingProcess[]> => {
    const deadline = deps.now() + timeoutMs
    let remaining = [...targets]
    while (remaining.length > 0) {
      const liveByPid = new Map(
        (await deps.scanMacHolders(context.path, roots)).map((entry) => [entry.pid, entry])
      )
      remaining = remaining.filter((target) => liveByPid.get(target.pid)?.name === target.name)
      if (remaining.length === 0 || deps.now() >= deadline) {
        return remaining
      }
      await deps.sleep(Math.min(TERMINATION_POLL_INTERVAL_MS, Math.max(1, deadline - deps.now())))
    }
    return []
  }

  const afterTerm = await waitUntilReleased(
    await sendVerifiedSignals('SIGTERM', approved),
    TERM_WAIT_TIMEOUT_MS
  )
  if (afterTerm.length === 0) {
    return
  }
  const afterKill = await waitUntilReleased(
    await sendVerifiedSignals('SIGKILL', afterTerm),
    KILL_WAIT_TIMEOUT_MS
  )
  for (const stubborn of afterKill) {
    const row = await deps.readProcessRow(stubborn.pid, stubborn.identity.startResolution)
    if (
      row &&
      row !== 'unverifiable' &&
      isSameVerifiedMacProcess(stubborn.identity, row, deps.now())
    ) {
      throw new Error(
        `Process ${stubborn.name} (PID ${stubborn.pid}) is still using ${context.path} after termination. Close it manually and retry.`
      )
    }
  }
}
