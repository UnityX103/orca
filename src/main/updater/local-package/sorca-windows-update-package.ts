import { spawnProcess } from '@orca/process-host'
import type { ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { win32 as paths } from 'node:path'
import { SORCA_RELEASE_VERSION } from '../../../shared/app-lifecycle/identity/sorca-build-version'
import {
  findUnexpectedOrcaInstallEntries,
  hasDedicatedOrcaInstallLayout
} from '../lifecycle/windows-update-install-directory'
import { compareSOrcaBuilds } from '../releases/sorca-build-order'
import {
  copyVerifiedPackage,
  SOrcaPackageError,
  type SOrcaPackageDigest,
  type SOrcaPackageSource
} from './sorca-verified-package'

const RESULT_FILE = 'sorca-update-result.txt'
const CONSUMED_RESULT_FILE = 'sorca-update-consumed.txt'
const VERSION_FILE = 'sorca-update-version.txt'
const STAGING_MAX_AGE_MS = 24 * 60 * 60 * 1000

type WindowsUpdateOutcome =
  | 'installed'
  | 'another-instance-running'
  | 'install-location-changed'
  | 'process-list-unavailable'
  | 'previous-uninstall-failed'

type WindowsUpdateReceipt = { outcome: WindowsUpdateOutcome; version?: string }

function readUpdateOutcome(value: string): WindowsUpdateOutcome | undefined {
  switch (value) {
    case 'installed':
    case 'another-instance-running':
    case 'install-location-changed':
    case 'process-list-unavailable':
    case 'previous-uninstall-failed':
      return value
    default:
      return undefined
  }
}

function windowsUpdateCache(userDataPath: string): string {
  const profile = createHash('sha256')
    .update(paths.resolve(userDataPath).toLowerCase())
    .digest('hex')
  return paths.join(tmpdir(), `sorca-updates-${profile.slice(0, 24)}`)
}

export async function clearCompletedSOrcaWindowsUpdates(
  userDataPath: string,
  installedVersion: string
): Promise<WindowsUpdateReceipt | undefined> {
  const cache = windowsUpdateCache(userDataPath)
  if (!(await lstat(cache).catch(() => null))?.isDirectory()) {
    return
  }
  let newest: { receipt?: WindowsUpdateReceipt; modifiedAt: number } | undefined
  const cleanup: Promise<void>[] = []
  for (const entry of await readdir(cache, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^attempt-[a-zA-Z0-9]{6}$/.test(entry.name)) {
      continue
    }
    const root = paths.join(cache, entry.name)
    const resultFile = paths.join(root, RESULT_FILE)
    const consumedFile = paths.join(root, CONSUMED_RESULT_FILE)
    const resultInfo = await lstat(resultFile).catch(() => null)
    const outcome =
      resultInfo?.isFile() && resultInfo.size <= 64
        ? readUpdateOutcome((await readFile(resultFile, 'utf8').catch(() => '')).trim())
        : undefined
    const rootInfo = await lstat(root).catch(() => null)
    const expired = rootInfo && Date.now() - rootInfo.mtimeMs >= STAGING_MAX_AGE_MS
    let consumed = await lstat(consumedFile).catch(() => null)
    if (outcome && resultInfo && !consumed) {
      const versionFile = paths.join(root, VERSION_FILE)
      const versionInfo = await lstat(versionFile).catch(() => null)
      const versionText =
        versionInfo?.isFile() && versionInfo.size <= 64
          ? (await readFile(versionFile, 'utf8').catch(() => '')).trim()
          : ''
      const version = SORCA_RELEASE_VERSION.test(versionText) ? versionText : undefined
      const claimed = await rename(resultFile, consumedFile).then(
        () => true,
        () => false
      )
      if (claimed) {
        consumed = resultInfo
        const current =
          !expired &&
          (!versionInfo || version !== undefined) &&
          (outcome === 'installed' || !version || compareSOrcaBuilds(version, installedVersion) > 0)
        if (!newest || resultInfo.mtimeMs > newest.modifiedAt) {
          newest = {
            modifiedAt: resultInfo.mtimeMs,
            receipt: current ? { outcome, version } : undefined
          }
        }
        console.info('[sorca-update] Finished Windows installation attempt:', outcome)
      }
    }
    if (consumed && (!newest || consumed.mtimeMs > newest.modifiedAt)) {
      newest = { modifiedAt: consumed.mtimeMs }
    }
    if (consumed || expired) {
      // Keep the durable acknowledgment until the executable can be unlinked.
      const installer = paths.join(root, 'orca-windows-setup.exe')
      cleanup.push(
        rm(installer, { force: true, recursive: true, maxRetries: 2, retryDelay: 100 })
          .then(() => discardSOrcaWindowsPackage(root))
          .catch(console.warn)
      )
    }
  }
  await Promise.all(cleanup)
  return newest?.receipt
}

export type StagedSOrcaWindowsPackage = {
  root: string
  installer: string
  version: string
  target: string
  expected: SOrcaPackageDigest
}

export async function sorcaWindowsInstallDirectory(executable: string): Promise<string> {
  const localAppData = process.env.LOCALAPPDATA
  // Only the ordinary per-user installer layout is eligible for silent use without elevation.
  if (
    process.platform !== 'win32' ||
    process.arch !== 'x64' ||
    !localAppData ||
    !paths.isAbsolute(localAppData)
  ) {
    throw new SOrcaPackageError('install-location')
  }
  const target = paths.join(localAppData, 'Programs', 'orca')
  const expectedExe = paths.join(target, 'Orca.exe')
  if (expectedExe.toLowerCase() !== executable.toLowerCase()) {
    console.warn('[sorca-update] Rejected Windows install directory: unexpected executable path', {
      executable,
      expectedExe
    })
    throw new SOrcaPackageError('install-location')
  }
  const canonicalTarget = await realpath(target)
  if (canonicalTarget.toLowerCase() !== target.toLowerCase()) {
    console.warn('[sorca-update] Rejected Windows install directory: redirected install path', {
      target,
      canonicalTarget
    })
    throw new SOrcaPackageError('install-location')
  }
  const entries = await readdir(target, { withFileTypes: true })
  if (!hasDedicatedOrcaInstallLayout(entries)) {
    console.warn('[sorca-update] Rejected Windows install directory: unexpected layout', {
      target,
      unexpectedEntries: findUnexpectedOrcaInstallEntries(entries)
    })
    throw new SOrcaPackageError('install-location')
  }
  return target
}

export async function stageSOrcaWindowsPackage(options: {
  source: Exclude<SOrcaPackageSource, string>
  executable: string
  userDataPath: string
  version: string
  expected: SOrcaPackageDigest
  signal: AbortSignal
}): Promise<StagedSOrcaWindowsPackage> {
  const { source, executable, userDataPath, expected, version, signal } = options
  const target = await sorcaWindowsInstallDirectory(executable)
  const cache = windowsUpdateCache(userDataPath)
  await mkdir(cache, { recursive: true })
  if (!(await lstat(cache)).isDirectory()) {
    throw new SOrcaPackageError('install-location')
  }
  const root = await mkdtemp(paths.join(cache, 'attempt-'))
  const installer = paths.join(root, 'orca-windows-setup.exe')
  try {
    await copyVerifiedPackage(source, installer, expected, signal)
    await writeFile(paths.join(root, VERSION_FILE), version, { flag: 'wx' })
    return { root, installer, target, expected, version }
  } catch (error) {
    await discardSOrcaWindowsPackage(root).catch(console.warn)
    throw error
  }
}

export function discardSOrcaWindowsPackage(root: string): Promise<void> {
  return rm(root, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 })
}

async function verifyInstaller({ installer, expected }: StagedSOrcaWindowsPackage): Promise<void> {
  const entry = await lstat(installer)
  if (!entry.isFile() || entry.size !== expected.size) {
    throw new SOrcaPackageError('invalid-package')
  }
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(installer, { signal: AbortSignal.timeout(30_000) })) {
    hash.update(chunk)
  }
  if (hash.digest('hex') !== expected.sha256) {
    throw new SOrcaPackageError('invalid-package')
  }
}

export function shouldRunSOrcaWindowsInstallerSilently(
  options: { restart: boolean; interactive?: boolean },
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (!options.restart || options.interactive === false) {
    return true
  }
  return env.ORCA_BACKGROUND_LAUNCH === '1'
}

export function buildSOrcaWindowsInstallerArgs(options: {
  restart: boolean
  silent: boolean
}): string[] {
  const args = ['--updated']
  // Non-silent one-click NSIS always launches the app after install, so never drop /S without restart.
  if (options.silent || !options.restart) {
    args.push('/S')
  }
  args.push('--orca-deferred-update')
  if (options.restart) {
    args.push('--force-run')
  }
  return args
}

export async function applySOrcaWindowsPackage(
  staged: StagedSOrcaWindowsPackage,
  executable: string,
  installedVersion: string,
  restart: boolean,
  canInstall: () => boolean,
  options?: { interactive?: boolean }
): Promise<ChildProcess | undefined> {
  let handedOff = false
  try {
    if (!canInstall() || compareSOrcaBuilds(staged.version, installedVersion) <= 0) {
      return
    }
    await verifyInstaller(staged)
    if ((await sorcaWindowsInstallDirectory(executable)) !== staged.target || !canInstall()) {
      return
    }
    const silent = shouldRunSOrcaWindowsInstallerSilently({
      restart,
      interactive: options?.interactive
    })
    const args = buildSOrcaWindowsInstallerArgs({ restart, silent })
    const installer = spawnProcess({
      program: staged.installer,
      args,
      env: { ...process.env, ORCA_SORCA_EXPECTED_INSTALL_DIRECTORY: staged.target },
      detached: true,
      stdio: 'ignore'
    })
    await new Promise<void>((resolve, reject) => {
      installer.once('spawn', resolve)
      installer.once('error', reject)
    })
    handedOff = true
    installer.unref()
    return installer
  } finally {
    if (!handedOff) {
      await discardSOrcaWindowsPackage(staged.root).catch(console.warn)
    }
  }
}
