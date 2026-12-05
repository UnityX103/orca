import { runProcess } from '@orca/process-host'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'
import { toHostFilesystemPath } from '../../filesystem/host-tree-removal'

const DIRECTORY_USE_PROBE = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class OrcaDirectoryUse {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern SafeFileHandle CreateFileW(string path, uint access, uint share,
    IntPtr security, uint disposition, uint flags, IntPtr template);

  public static int Check(string path) {
    const uint deleteAccess = 0x10000, shareAll = 7, openExisting = 3;
    const uint backupSemantics = 0x02000000, openReparsePoint = 0x00200000;
    using (var handle = CreateFileW(path, deleteAccess, shareAll, IntPtr.Zero,
      openExisting, backupSemantics | openReparsePoint, IntPtr.Zero)) {
      return handle.IsInvalid ? Marshal.GetLastWin32Error() : 0;
    }
  }
}
'@
[Console]::WriteLine([OrcaDirectoryUse]::Check($env:ORCA_RECYCLE_DIRECTORY_PROBE_PATH))
`

export async function assertWindowsRecycleDirectoryUnheld(path: string): Promise<void> {
  const result = await runProcess({
    program: windowsPowerShellPath(),
    args: ['-NoProfile', '-NonInteractive', '-Command', DIRECTORY_USE_PROBE],
    env: { ...process.env, ORCA_RECYCLE_DIRECTORY_PROBE_PATH: toHostFilesystemPath(path) },
    timeoutMs: 8_000,
    maxOutputBytes: 4096,
    killOnOutputLimit: true,
    terminationBarrier: true
  })
  const status = result.stdout.trim()
  if (!result.timedOut && !result.outputTruncated && result.code === 0) {
    if (status === '0') {
      return
    }
    if (status === '32' || status === '33') {
      throw new Error(`A host process still holds the workspace directory ${path}.`)
    }
  }
  throw new Error(`Could not verify use of the directory ${path}. Retry the operation.`)
}
