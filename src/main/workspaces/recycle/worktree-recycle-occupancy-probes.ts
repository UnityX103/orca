import { runProcess } from '@orca/process-host'
import { realpath } from 'node:fs/promises'
import { containsPath, getPathOps } from '../removal/worktree-removal-home-guard'
import { LSOF_NONBLOCKING_ARGS } from '../../../shared/process-observation/lsof-nonblocking-args'
import {
  WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
  WORKTREE_RECYCLE_MAX_OCCUPYING_PROCESSES,
  WorktreeRecycleHostOccupancyError,
  type WorktreeRecycleOccupyingProcess
} from '../../../shared/worktree/recycle/worktree-recycle-occupancy'
import { normalizeMacRecyclePath } from './worktree-recycle-path-comparison'

const OCCUPANCY_SUMMARY_LIMIT = 5

export function formatHolderSummary(processes: readonly WorktreeRecycleOccupyingProcess[]): string {
  const shown = processes
    .slice(0, OCCUPANCY_SUMMARY_LIMIT)
    .map((entry) => `${entry.name} (PID ${entry.pid})`)
  if (processes.length > OCCUPANCY_SUMMARY_LIMIT) {
    shown.push(`+${processes.length - OCCUPANCY_SUMMARY_LIMIT} more`)
  }
  return shown.join(', ')
}

export async function assertWindowsRecyclePathUnused(path: string): Promise<void> {
  const { readWindowsProcessTableFresh } = await import('../../windows/windows-process-table')
  const { assertWindowsRecycleDirectoryUnheld } = await import('./windows-recycle-directory-use')
  const rows = await readWindowsProcessTableFresh()
  const folders = [...new Set([path, await realpath(path)])]
  const matches = new Map<number, WorktreeRecycleOccupyingProcess>()
  for (const row of rows) {
    if (
      row.pid !== process.pid &&
      row.pid > 0 &&
      folders.some((folder) => windowsCommandReferencesPath(row.command, folder))
    ) {
      matches.set(row.pid, { pid: row.pid, name: row.name || `PID ${row.pid}` })
      if (matches.size >= WORKTREE_RECYCLE_MAX_OCCUPYING_PROCESSES) {
        break
      }
    }
  }
  if (matches.size > 0) {
    const processes = [...matches.values()]
    // Command-line matching does not prove handle ownership on Windows; never auto-terminate.
    throw new WorktreeRecycleHostOccupancyError(
      `A host process still references ${path} (${formatHolderSummary(processes)}).`,
      { kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND, path, processes, canTerminate: false }
    )
  }
  try {
    await assertWindowsRecycleDirectoryUnheld(path)
  } catch (error) {
    if (error instanceof Error && /still holds/.test(error.message)) {
      throw new WorktreeRecycleHostOccupancyError(
        error.message,
        { kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND, path, processes: [], canTerminate: false },
        { cause: error }
      )
    }
    throw error
  }
}

export async function scanMacPathHolders(
  _path: string,
  roots: string[]
): Promise<WorktreeRecycleOccupyingProcess[]> {
  const result = await runProcess({
    program: '/usr/sbin/lsof',
    args: [...LSOF_NONBLOCKING_ARGS, '-nP', '-F0pcfn'],
    timeoutMs: 8_000,
    maxOutputBytes: 8 * 1024 * 1024,
    killOnOutputLimit: true
  })
  if (result.timedOut || result.outputTruncated || result.code !== 0 || !result.stdout) {
    throw new Error('Could not verify open workspace files on this host. Retry the operation.')
  }
  let pid: number | undefined
  let command: string | undefined
  const holders = new Map<number, WorktreeRecycleOccupyingProcess>()
  for (const raw of result.stdout.split('\0')) {
    const field = raw.replace(/^\n/, '')
    if (field.startsWith('p')) {
      pid = Number(field.slice(1))
      command = undefined
    } else if (field.startsWith('c')) {
      command = field.slice(1)
    } else if (field.startsWith('n/') && pid !== undefined && pid !== process.pid && pid > 0) {
      const name = normalizeMacRecyclePath(field.slice(1))
      if (roots.some((root) => containsPath(root, name, getPathOps(root)))) {
        holders.set(pid, { pid, name: command || `PID ${pid}` })
        if (holders.size >= WORKTREE_RECYCLE_MAX_OCCUPYING_PROCESSES) {
          break
        }
      }
    }
  }
  return [...holders.values()]
}

export async function assertMacPathContainsNoMount(path: string, roots: string[]): Promise<void> {
  const result = await runProcess({
    program: '/sbin/mount',
    args: [],
    timeoutMs: 8_000,
    maxOutputBytes: 1024 * 1024,
    killOnOutputLimit: true
  })
  for (const row of result.stdout.trimEnd().split('\n')) {
    const suffix = row.lastIndexOf(' (')
    const candidates = [...row.matchAll(/ on (?=\/)/g)]
    if (
      result.timedOut ||
      result.outputTruncated ||
      result.code !== 0 ||
      !row.endsWith(')') ||
      suffix === -1 ||
      candidates.length === 0
    ) {
      throw new Error('Could not verify workspace mount boundaries. Retry the operation.')
    }
    if (
      candidates.some(({ index, 0: delimiter }) => {
        const mount = normalizeMacRecyclePath(row.slice(index + delimiter.length, suffix))
        return (
          mount.startsWith('/') && roots.some((root) => containsPath(root, mount, getPathOps(root)))
        )
      })
    ) {
      throw new Error(`A filesystem is mounted inside the workspace ${path}.`)
    }
  }
}

function windowsCommandReferencesPath(command: string, path: string): boolean {
  const needle = path
    .replaceAll('\\', '/')
    .replace(/^\/\/\?\//, '')
    .toLowerCase()
  const text = command.replaceAll('\\', '/').toLowerCase()
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) {
    if (!text[at + needle.length] || /[/\s"']/.test(text[at + needle.length])) {
      return true
    }
  }
  return false
}
