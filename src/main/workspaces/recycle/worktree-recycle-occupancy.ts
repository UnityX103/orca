import { runProcess } from '@orca/process-host'
import { realpath } from 'node:fs/promises'
import { containsPath, getPathOps } from '../removal/worktree-removal-home-guard'
import { LSOF_NONBLOCKING_ARGS } from '../../../shared/process-observation/lsof-nonblocking-args'
import { normalizeMacRecyclePath } from './worktree-recycle-path-comparison'

const OCCUPANCY_GRACE_ATTEMPTS = 8
const OCCUPANCY_GRACE_INTERVAL_MS = 300

function isTransientOccupancyError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  return /still (?:references|holds|has an open file)/.test(error.message)
}

/** Briefly wait for just-slept agent/MCP child processes to release cwd before failing occupancy. */
export async function assertHostRecyclePathUnusedWithGrace(path: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await assertHostRecyclePathUnused(path)
      return
    } catch (error) {
      if (attempt >= OCCUPANCY_GRACE_ATTEMPTS || !isTransientOccupancyError(error)) {
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, OCCUPANCY_GRACE_INTERVAL_MS))
    }
  }
}

export async function assertHostRecyclePathUnused(path: string): Promise<void> {
  if (process.platform === 'win32') {
    const { readWindowsProcessTableFresh } = await import('../../windows/windows-process-table')
    const { assertWindowsRecycleDirectoryUnheld } = await import('./windows-recycle-directory-use')
    const rows = await readWindowsProcessTableFresh()
    const folders = [...new Set([path, await realpath(path)])]
    const processUsingPath = rows.find(
      (row) =>
        row.pid !== process.pid &&
        folders.some((folder) => windowsCommandReferencesPath(row.command, folder))
    )
    if (processUsingPath) {
      throw new Error(`A host process still references ${path} (${processUsingPath.name}).`)
    }
    await assertWindowsRecycleDirectoryUnheld(path)
    return
  }
  if (process.platform === 'darwin') {
    const physicalPath = await realpath(path)
    const roots = [...new Set([path, physicalPath].map(normalizeMacRecyclePath))]
    await Promise.all([assertMacPathUnused(path, roots), assertMacPathContainsNoMount(path, roots)])
  }
}

async function assertMacPathUnused(path: string, roots: string[]): Promise<void> {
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
  const holders = new Map<number, string>()
  for (const raw of result.stdout.split('\0')) {
    const field = raw.replace(/^\n/, '')
    if (field.startsWith('p')) {
      pid = Number(field.slice(1))
      command = undefined
    } else if (field.startsWith('c')) {
      command = field.slice(1)
    } else if (field.startsWith('n/') && pid !== undefined && pid !== process.pid) {
      const name = normalizeMacRecyclePath(field.slice(1))
      if (roots.some((root) => containsPath(root, name, getPathOps(root)))) {
        holders.set(pid, command ? `${command} (PID ${pid})` : `PID ${pid}`)
        if (holders.size >= 5) {
          break
        }
      }
    }
  }
  if (holders.size > 0) {
    const summary = [...holders.values()].join(', ')
    throw new Error(
      `A host process still has an open file or working directory in ${path}: ${summary}.`
    )
  }
}

async function assertMacPathContainsNoMount(path: string, roots: string[]): Promise<void> {
  const result = await runProcess({
    program: '/sbin/mount',
    args: [],
    timeoutMs: 8_000,
    maxOutputBytes: 1024 * 1024,
    killOnOutputLimit: true
  })
  const mounts = result.stdout.trimEnd().split('\n')
  for (const row of mounts) {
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
