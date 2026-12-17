export const WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND = 'worktree_recycle_host_occupancy'
export const WORKTREE_RECYCLE_MAX_OCCUPYING_PROCESSES = 50
export const WORKTREE_RECYCLE_APPROVAL_TOKEN_PATTERN = /^[0-9a-f]{64}$/

export type WorktreeRecycleOccupyingProcess = {
  pid: number
  name: string
}

export type WorktreeRecycleTerminateOccupancyApproval = {
  token: string
  processes: WorktreeRecycleOccupyingProcess[]
}

export type WorktreeRecycleHostOccupancy = {
  kind: typeof WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND
  path: string
  processes: WorktreeRecycleOccupyingProcess[]
  canTerminate: boolean
  approvalToken?: string
}

export class WorktreeRecycleHostOccupancyError extends Error {
  readonly data: WorktreeRecycleHostOccupancy

  constructor(message: string, data: WorktreeRecycleHostOccupancy, options?: ErrorOptions) {
    super(message, options)
    this.name = 'WorktreeRecycleHostOccupancyError'
    this.data = data
  }
}

/** Electron strips custom Error properties over IPC, so local handlers return occupancy refusal as a value. */
export type WorktreeRecycleHostOccupancyReply = {
  occupancyRefused: WorktreeRecycleHostOccupancy
  message: string
}

function isValidOccupyingProcess(value: unknown): value is WorktreeRecycleOccupyingProcess {
  if (typeof value !== 'object' || value === null || !('pid' in value) || !('name' in value)) {
    return false
  }
  const keys = Object.keys(value)
  if (keys.length !== 2) {
    return false
  }
  return (
    typeof value.pid === 'number' &&
    Number.isSafeInteger(value.pid) &&
    value.pid > 0 &&
    typeof value.name === 'string' &&
    value.name.length > 0 &&
    value.name.length <= 256
  )
}

/** Strict decoder: malformed payloads or leaked extra fields read as no structured refusal. */
export function readWorktreeRecycleHostOccupancy(
  data: unknown
): WorktreeRecycleHostOccupancy | null {
  if (
    typeof data !== 'object' ||
    data === null ||
    !('kind' in data) ||
    !('path' in data) ||
    !('canTerminate' in data) ||
    !('processes' in data)
  ) {
    return null
  }
  if (data.kind !== WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND) {
    return null
  }
  if (typeof data.path !== 'string' || data.path.length === 0) {
    return null
  }
  if (typeof data.canTerminate !== 'boolean') {
    return null
  }
  if (
    !Array.isArray(data.processes) ||
    data.processes.length > WORKTREE_RECYCLE_MAX_OCCUPYING_PROCESSES
  ) {
    return null
  }
  const processes: WorktreeRecycleOccupyingProcess[] = []
  const seenPids = new Set<number>()
  for (const item of data.processes) {
    if (!isValidOccupyingProcess(item) || seenPids.has(item.pid)) {
      return null
    }
    seenPids.add(item.pid)
    processes.push({ pid: item.pid, name: item.name })
  }
  const token = 'approvalToken' in data ? data.approvalToken : undefined
  if (data.canTerminate) {
    if (
      processes.length === 0 ||
      typeof token !== 'string' ||
      !WORKTREE_RECYCLE_APPROVAL_TOKEN_PATTERN.test(token)
    ) {
      return null
    }
    return {
      kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
      path: data.path,
      processes,
      canTerminate: true,
      approvalToken: token
    }
  }
  if (token !== undefined) {
    return null
  }
  return {
    kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
    path: data.path,
    processes,
    canTerminate: false
  }
}

export function isWorktreeRecycleHostOccupancyReply(
  reply: unknown
): reply is WorktreeRecycleHostOccupancyReply {
  return typeof reply === 'object' && reply !== null && 'occupancyRefused' in reply
}
