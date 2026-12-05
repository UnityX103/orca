import { isAbsolute, normalize } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isVsCodeLauncherExecutable } from '../../shared/editor/launch/remote-ssh-editor-launcher'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { isWindowsAbsolutePathLike } from '../../shared/file-access/cross-platform-path'
import { isRuntimeFileOpenPosition } from '../../shared/file-access/runtime-editor-file-open'
import { isWslUncPath } from '../../shared/file-access/wsl-paths'
import { formatFileLinkLocation } from '../../shared/file-links/file-link-location'
import {
  realpathWithoutArchiveLock,
  statWithoutArchiveLock
} from '../filesystem/asar-transparent-fs'
import { isDescendantOrEqualAsync } from '../filesystem/local-file-io/filesystem-path-containment'
import type { ExternalEditorLaunchSpec } from './external-editor-launch'
import type { ShellOpenExternalEditorRequest } from '../../shared/shell/opening/shell-open-types'

function isNativeEditorPath(value: string): boolean {
  return process.platform === 'win32'
    ? isWindowsAbsolutePathLike(value) && !/^[/\\]{2}[.?][/\\]/.test(value) && !isWslUncPath(value)
    : isAbsolute(value)
}

async function validateWorkspaceRoot(
  requestedRoot: unknown,
  filePath: string,
  realFile: string
): Promise<string | undefined> {
  if (typeof requestedRoot !== 'string') {
    return undefined
  }
  const root = normalize(requestedRoot)
  if (!isNativeEditorPath(root) || !(await isDescendantOrEqualAsync(filePath, root))) {
    return undefined
  }
  try {
    const [rootStat, realRoot] = await Promise.all([
      statWithoutArchiveLock(root),
      realpathWithoutArchiveLock(root)
    ])
    if (
      rootStat.isDirectory() &&
      isNativeEditorPath(realRoot) &&
      (await isDescendantOrEqualAsync(realFile, realRoot))
    ) {
      return root
    }
  } catch {
    // A stale workspace can still have an openable file.
  }
  return undefined
}

function supportsGotoPath(path: string, windows: boolean): boolean {
  // --goto parses colons in every path, including the folder URI after decoding.
  return !(windows ? path.replace(/^[a-z]:/i, '') : path).includes(':')
}

export async function withLocalVsCodeFileContext(
  spec: ExternalEditorLaunchSpec,
  filePath: string,
  context: Pick<ShellOpenExternalEditorRequest, 'ownerHostId' | 'workspaceRoot' | 'position'>
): Promise<ExternalEditorLaunchSpec> {
  if (
    context.ownerHostId !== LOCAL_EXECUTION_HOST_ID ||
    spec.kind !== 'executable' ||
    !isVsCodeLauncherExecutable(spec.spawnCmd) ||
    (!context.workspaceRoot && !context.position) ||
    !isNativeEditorPath(filePath)
  ) {
    return spec
  }
  try {
    const [fileStat, realFile] = await Promise.all([
      statWithoutArchiveLock(filePath),
      realpathWithoutArchiveLock(filePath)
    ])
    if (!fileStat.isFile() || !isNativeEditorPath(realFile)) {
      return spec
    }
    const workspaceRoot = await validateWorkspaceRoot(context.workspaceRoot, filePath, realFile)
    const windows = process.platform === 'win32'
    const position =
      isRuntimeFileOpenPosition(context.position) &&
      supportsGotoPath(filePath, windows) &&
      (!workspaceRoot || supportsGotoPath(workspaceRoot, windows))
        ? context.position
        : undefined
    if (!workspaceRoot && !position) {
      return spec
    }
    const file = pathToFileURL(filePath)
    // VS Code classifies the raw URI by extension before decoding it.
    const fileUri = file.href.replace(
      /\.code-workspace$/i,
      (extension) => `%2E${extension.slice(1)}`
    )
    const spawnArgs = workspaceRoot
      ? // VS Code finds an exact open folder before applying --new-window to unmatched folders.
        ['--new-window', `--folder-uri=${pathToFileURL(workspaceRoot).href}`]
      : []
    if (position) {
      spawnArgs.push('--goto')
    }
    const targetUri = position
      ? formatFileLinkLocation({ pathText: fileUri, ...position })
      : fileUri
    spawnArgs.push(`--file-uri=${targetUri}`)
    return { ...spec, spawnArgs }
  } catch {
    return spec
  }
}
