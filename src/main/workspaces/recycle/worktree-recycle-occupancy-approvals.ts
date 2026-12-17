import { randomBytes } from 'node:crypto'
import type { WorktreeRecycleOccupyingProcess } from '../../../shared/worktree/recycle/worktree-recycle-occupancy'
import { readOrcaChromiumProcessPids } from '../../pty/process-retirement/orca-chromium-process-pids'
import { hasUnambiguousStartTime } from '../../pty/process-retirement/pty-descendant-termination'
import { sameProviderProcess } from '../../provider-process/provider-group-orphan-guard'
import type { ProviderProcessRow } from '../../provider-process/provider-process-row-read'

const APPROVAL_TOKEN_TTL_MS = 10 * 60 * 1_000
const MAX_APPROVAL_TOKENS = 64

export type RecycleOccupancyApprovalContext = {
  hostId: string
  worktreeId: string
  expectedInstanceId: string
  expectedRuleHash: string
  path: string
  physicalPath: string
  checkoutIdentity: string
}

export type VerifiedOccupyingProcess = {
  pid: number
  name: string
  identity: ProviderProcessRow
}

type RecycleOccupancyApprovalRecord = RecycleOccupancyApprovalContext & {
  processes: VerifiedOccupyingProcess[]
  expiresAt: number
}

const approvalTokens = new Map<string, RecycleOccupancyApprovalRecord>()

export function clearWorktreeRecycleOccupancyApprovalsForTest(): void {
  approvalTokens.clear()
}

function pruneExpiredApprovals(now: number): void {
  for (const [token, record] of approvalTokens) {
    if (record.expiresAt <= now) {
      approvalTokens.delete(token)
    }
  }
}

export function mintOccupancyApprovalToken(
  context: RecycleOccupancyApprovalContext,
  processes: VerifiedOccupyingProcess[],
  now: number
): string {
  pruneExpiredApprovals(now)
  while (approvalTokens.size >= MAX_APPROVAL_TOKENS) {
    const oldest = approvalTokens.keys().next().value
    if (!oldest) {
      break
    }
    approvalTokens.delete(oldest)
  }
  const token = randomBytes(32).toString('hex')
  approvalTokens.set(token, {
    ...context,
    processes,
    expiresAt: now + APPROVAL_TOKEN_TTL_MS
  })
  return token
}

export function consumeOccupancyApprovalToken(
  token: string,
  context: RecycleOccupancyApprovalContext,
  requestedProcesses: readonly WorktreeRecycleOccupyingProcess[],
  now: number
): VerifiedOccupyingProcess[] {
  const record = approvalTokens.get(token)
  // Strict one-time consumption regardless of whether validation succeeds.
  approvalTokens.delete(token)
  pruneExpiredApprovals(now)
  if (!record || record.expiresAt <= now) {
    throw new Error(
      'The process termination approval expired or was already used. Retry recycling to review current processes.'
    )
  }
  if (
    record.hostId !== context.hostId ||
    record.worktreeId !== context.worktreeId ||
    record.expectedInstanceId !== context.expectedInstanceId ||
    record.expectedRuleHash !== context.expectedRuleHash ||
    record.path !== context.path ||
    record.physicalPath !== context.physicalPath ||
    record.checkoutIdentity !== context.checkoutIdentity
  ) {
    throw new Error(
      'The process termination approval does not match this workspace or recycle rule. Retry recycling to review current processes.'
    )
  }
  if (requestedProcesses.length === 0) {
    throw new Error('Select at least one occupying process to close.')
  }
  const byPid = new Map(record.processes.map((entry) => [entry.pid, entry]))
  const matched: VerifiedOccupyingProcess[] = []
  const seenPids = new Set<number>()
  for (const requested of requestedProcesses) {
    if (seenPids.has(requested.pid)) {
      throw new Error('The process termination approval contains duplicate PIDs.')
    }
    seenPids.add(requested.pid)
    const verified = byPid.get(requested.pid)
    if (!verified || verified.name !== requested.name) {
      throw new Error(
        'The requested process list does not match the approved occupying processes. Retry recycling to review current processes.'
      )
    }
    matched.push(verified)
  }
  return matched
}

/** Returns null when Electron browser main cannot read Chromium metrics (fail closed); empty Chromium set in daemon/CLI/tests stays admissible. */
export function getProtectedHostPids(
  readOwnChromiumPids: () => ReadonlySet<number> | null = readOrcaChromiumProcessPids
): ReadonlySet<number> | null {
  const ownChromiumPids = readOwnChromiumPids()
  if (ownChromiumPids === null) {
    return null
  }
  const protectedPids = new Set<number>(ownChromiumPids)
  protectedPids.add(process.pid)
  if (Number.isSafeInteger(process.ppid) && process.ppid > 0) {
    protectedPids.add(process.ppid)
  }
  return protectedPids
}

export function isProtectedHostPid(
  pid: number,
  protectedPids: ReadonlySet<number> | null
): boolean {
  return protectedPids === null || !Number.isSafeInteger(pid) || pid <= 1 || protectedPids.has(pid)
}

export function isSameVerifiedMacProcess(
  expected: ProviderProcessRow,
  actual: ProviderProcessRow,
  now: number
): boolean {
  if (!sameProviderProcess(expected, actual) || actual.ppid !== expected.ppid) {
    return false
  }
  if (expected.startResolution === 'second' && !hasUnambiguousStartTime(actual.startedAt, now)) {
    return false
  }
  return true
}
