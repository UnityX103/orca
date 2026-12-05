import { runProcess } from '@orca/process-host'
import { containsPath, getPathOps } from '../removal/worktree-removal-home-guard'
import { LSOF_NONBLOCKING_ARGS } from '../../../shared/process-observation/lsof-nonblocking-args'

export async function assertHostRecyclePathUnused(path: string): Promise<void> {
  if (process.platform === 'win32') {
    const { readWindowsProcessTableFresh } = await import('../../windows/windows-process-table')
    const rows = await readWindowsProcessTableFresh()
    const folder = path.replaceAll('\\', '/').toLowerCase()
    const processUsingPath = rows.find(
      (row) =>
        row.pid !== process.pid && row.command.replaceAll('\\', '/').toLowerCase().includes(folder)
    )
    if (processUsingPath) {
      throw new Error(`A host process still references ${path} (${processUsingPath.name}).`)
    }
    return
  }
  if (process.platform === 'darwin') {
    const result = await runProcess({
      program: '/usr/sbin/lsof',
      args: [...LSOF_NONBLOCKING_ARGS, '-nP', '-a', '-d', 'cwd', '-F0pn'],
      timeoutMs: 8_000,
      maxOutputBytes: 2 * 1024 * 1024,
      killOnOutputLimit: true
    })
    if (result.timedOut || result.outputTruncated || result.code !== 0) {
      throw new Error('Could not verify process working directories on the execution host.')
    }
    const pathOps = getPathOps(path)
    if (
      result.stdout
        .split('\0')
        .some((field) => field.startsWith('n') && containsPath(path, field.slice(1), pathOps))
    ) {
      throw new Error(`A host process still has a working directory in ${path}.`)
    }
  }
}
