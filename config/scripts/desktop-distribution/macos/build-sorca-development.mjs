import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, createReadStream, existsSync, openSync } from 'node:fs'
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  writeFile
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import distribution from '../../../orca-distribution.cjs'
import {
  readSOrcaDevelopmentPackage,
  sorcaDevelopmentDirectory,
  sorcaDevelopmentManifest
} from '../../../../src/main/updater/local-package/sorca-development-manifest.ts'
import {
  discardStagedSOrcaPackage,
  installStagedSOrcaPackage,
  readInstalledSOrcaVersion,
  stageSOrcaMacPackage
} from '../../../../src/main/updater/local-package/sorca-mac-update-package.ts'
import { getRunningMacAppPid, requestMacAppQuit } from './request-mac-app-quit.mjs'

const repo = fileURLToPath(new URL('../../../..', import.meta.url))
const systemApp = '/Applications/Orca.app'
const bundleIdentifier = 'com.stablyai.orca'
const app = resolve(
  process.env.ORCA_APP_PATH ||
    process.env.SORCA_APP_PATH ||
    (existsSync(systemApp) ? systemApp : join(homedir(), 'Applications', 'Orca.app'))
)
const appExecutables = new Set([
  join(app, 'Contents', 'MacOS', 'Orca'),
  '/Applications/SOrca.app/Contents/MacOS/SOrca',
  join(homedir(), 'Applications', 'SOrca.app', 'Contents', 'MacOS', 'SOrca')
])
const { macInstaller: artifactName, buildBaseVersion } = distribution
const logPath = join(sorcaDevelopmentDirectory, 'install.log')
const installLockPath = join(sorcaDevelopmentDirectory, 'install.lock')
const signingIdentityPath = join(sorcaDevelopmentDirectory, 'signing-identity')

function isOrcaRunning() {
  return execFileSync('/bin/ps', ['-ax', '-o', 'comm='], { encoding: 'utf8' })
    .split('\n')
    .some((command) => appExecutables.has(command.trim()))
}

function run(program, args, env = process.env) {
  execFileSync(program, args, { cwd: repo, env, stdio: 'inherit' })
}

async function fileSha256(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

async function getSigningIdentity() {
  const output = execFileSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], {
    encoding: 'utf8'
  })
  const available = new Set(
    Array.from(
      output.matchAll(/^\s*\d+\)\s+([A-F0-9]{40}) "Apple Development:/gm),
      (match) => match[1]
    )
  )
  let pinned = await readFile(signingIdentityPath, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') {
      throw error
    }
    return ''
  })
  if (!pinned) {
    const selected = process.env.SORCA_MAC_LOCAL_SIGNING_IDENTITY?.trim().toUpperCase()
    const identity = selected || (available.size === 1 ? [...available][0] : undefined)
    if (!identity || !available.has(identity)) {
      throw new Error(
        'Select a valid Apple Development certificate with SORCA_MAC_LOCAL_SIGNING_IDENTITY.'
      )
    }
    try {
      await writeFile(signingIdentityPath, `${identity}\n`, { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if (error.code !== 'EEXIST') {
        throw error
      }
    }
    pinned = await readFile(signingIdentityPath, 'utf8')
  }
  const identity = pinned.trim()
  if (!available.has(identity)) {
    throw new Error(
      `The Apple Development certificate pinned in ${signingIdentityPath} is unavailable.`
    )
  }
  return identity
}

async function createDevelopmentPackage(installedVersion) {
  const signingIdentity = await getSigningIdentity()
  const packageVersion = JSON.parse(await readFile(join(repo, 'package.json'), 'utf8')).version
  const version = `${buildBaseVersion(packageVersion, installedVersion)}+local.${Date.now()}`
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim()
  const env = {
    ...process.env,
    ORCA_LOCAL_BUILD_VERSION: version,
    ORCA_BUILD_COMMIT: commit,
    SORCA_WINDOWS_QA: '0',
    SORCA_MAC_LOCAL_SIGNING_IDENTITY: signingIdentity
  }
  const output = await mkdtemp(join(sorcaDevelopmentDirectory, 'build-'))
  const manifest = join(output, 'latest.json')
  const packageDirectory = join(sorcaDevelopmentDirectory, 'packages', version)
  const image = join(packageDirectory, artifactName)
  const builtImage = join(output, artifactName)
  try {
    run('pnpm', ['run', 'build:release'], env)
    run('pnpm', ['run', 'ensure:electron-runtime'], env)
    run(
      'pnpm',
      [
        'exec',
        'electron-builder',
        '--config',
        'config/electron-builder.orca-distribution.config.cjs',
        '--mac',
        'dmg',
        '--arm64',
        '--publish',
        'never',
        `--config.directories.output=${output}`
      ],
      env
    )
    const packagedApp = join(output, 'mac-arm64', 'Orca.app')
    if ((await readInstalledSOrcaVersion(packagedApp)) !== version) {
      throw new Error('The packaged bundle does not have the development version')
    }
    const requirement = `=identifier "com.stablyai.orca" and anchor apple generic and certificate leaf = H"${signingIdentity}"`
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R', requirement, packagedApp])
    const terminalHost = join(packagedApp, 'Contents', 'Helpers', 'Orca Agents.app')
    run('/usr/bin/codesign', ['--verify', '--strict', '-R', requirement, terminalHost])
    const metadata = {
      version,
      path: image,
      size: (await stat(builtImage)).size,
      sha256: await fileSha256(builtImage)
    }
    await writeFile(manifest, `${JSON.stringify(metadata)}\n`, { mode: 0o600 })
    await mkdir(packageDirectory, { recursive: true, mode: 0o700 })
    await rename(builtImage, image)
    await rename(manifest, sorcaDevelopmentManifest)
    console.log(`Built ${image}`)
    return metadata
  } finally {
    await rm(output, { recursive: true, force: true })
  }
}

async function installDevelopmentPackage(staged, installedVersion) {
  while (isOrcaRunning()) {
    await delay(1000)
  }
  await mkdir(installLockPath, { mode: 0o700 })
  try {
    if ((await readSOrcaDevelopmentPackage())?.version !== staged.version) {
      await discardStagedSOrcaPackage(staged.root)
      console.log(`Skipped ${staged.version} because a newer package was built.`)
      return
    }
    if ((await readInstalledSOrcaVersion(app)) === staged.version) {
      await discardStagedSOrcaPackage(staged.root)
      console.log(`${staged.version} is already installed.`)
      return
    }
    await installStagedSOrcaPackage(staged, installedVersion)
    console.log(`Installed ${staged.version} in ${app}`)
    const backgroundEnvironment =
      process.env.ORCA_BACKGROUND_LAUNCH === '1' ? ['--env', 'ORCA_BACKGROUND_LAUNCH=1'] : []
    run('/usr/bin/open', ['-g', '-n', ...backgroundEnvironment, app])
  } finally {
    await rmdir(installLockPath)
  }
}

function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function buildLaunchdApplyPlist({ label, programArguments, workingDirectory, environment }) {
  const argsXml = programArguments.map((arg) => `    <string>${escapeXml(arg)}</string>`).join('\n')
  const envXml = Object.entries(environment)
    .filter(([, value]) => typeof value === 'string' && value.length > 0)
    .map(
      ([key, value]) => `    <key>${escapeXml(key)}</key>\n    <string>${escapeXml(value)}</string>`
    )
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(label)}</string>
  <key>ProgramArguments</key>
  <array>
${argsXml}
  </array>
  <key>WorkingDirectory</key>
  <string>${escapeXml(workingDirectory)}</string>
  <key>EnvironmentVariables</key>
  <dict>
${envXml}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <false/>
  <key>AbandonProcessGroup</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${escapeXml(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(logPath)}</string>
</dict>
</plist>
`
}

async function spawnDetachedApplyWorkerViaLaunchd(staged, installedVersion) {
  const uid = process.getuid?.()
  if (typeof uid !== 'number') {
    return null
  }
  const suffix = basename(staged.root).replace(/[^A-Za-z0-9._-]/g, '') || `${Date.now()}`
  const label = `com.unityx103.orca.dev-apply.${suffix}`
  const plistPath = join(sorcaDevelopmentDirectory, `${label}.plist`)
  const programArguments = [
    process.execPath,
    '--import',
    'tsx',
    import.meta.filename,
    '--apply-staged',
    JSON.stringify(staged),
    installedVersion
  ]
  const environment = {
    HOME: homedir(),
    PATH: process.env.PATH || '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    ORCA_APP_PATH: process.env.ORCA_APP_PATH || '',
    SORCA_APP_PATH: process.env.SORCA_APP_PATH || '',
    ORCA_BACKGROUND_LAUNCH: process.env.ORCA_BACKGROUND_LAUNCH || '',
    SORCA_LAUNCHD_APPLY_LABEL: label,
    SORCA_LAUNCHD_APPLY_PLIST: plistPath
  }
  await writeFile(
    plistPath,
    buildLaunchdApplyPlist({
      label,
      programArguments,
      workingDirectory: repo,
      environment
    }),
    { mode: 0o600 }
  )
  const domain = `gui/${uid}`
  try {
    execFileSync('/bin/launchctl', ['bootout', `${domain}/${label}`], { stdio: 'ignore' })
  } catch {
    // Ignore when no previous job with this label exists.
  }
  try {
    execFileSync('/bin/launchctl', ['bootstrap', domain, plistPath], { stdio: 'pipe' })
  } catch (error) {
    await rm(plistPath, { force: true }).catch(() => {})
    throw error
  }
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const queued = findQueuedInstaller()
    if (queued?.staged.root === staged.root) {
      return queued.pid
    }
    if ((await readInstalledSOrcaVersion(app)) === staged.version) {
      return null
    }
    await delay(100)
  }
  return 'launchd'
}

async function cleanupLaunchdApplyJob() {
  const plistPath = process.env.SORCA_LAUNCHD_APPLY_PLIST
  const label = process.env.SORCA_LAUNCHD_APPLY_LABEL
  if (plistPath) {
    await rm(plistPath, { force: true }).catch(() => {})
  }
  const uid = process.getuid?.()
  if (label && typeof uid === 'number') {
    const cleaner = spawn('/bin/launchctl', ['bootout', `gui/${uid}/${label}`], {
      detached: true,
      stdio: 'ignore'
    })
    cleaner.unref()
  }
}

async function installOrQueue(
  metadata,
  installedVersion,
  { queueOnly = false, source = metadata.path } = {}
) {
  if (queueOnly && !isOrcaRunning()) {
    throw new Error('Start Orca before queuing a local update.')
  }
  const staged = await stageSOrcaMacPackage({
    source,
    target: app,
    installedVersion,
    expected: metadata,
    signal: AbortSignal.timeout(240_000)
  })
  if (!isOrcaRunning()) {
    if (queueOnly) {
      await discardStagedSOrcaPackage(staged.root)
      throw new Error('Orca quit while the package was being prepared. Start it and try again.')
    }
    await installDevelopmentPackage(staged, installedVersion)
    return
  }
  // Launch via user launchd so quitting Orca or closing an agent/terminal shell cannot kill the waiting installer.
  let workerPid
  try {
    workerPid = await spawnDetachedApplyWorkerViaLaunchd(staged, installedVersion)
  } catch (launchdError) {
    console.warn(
      `launchd bootstrap failed (${launchdError instanceof Error ? launchdError.message : String(launchdError)}); falling back to detached spawn.`
    )
    let worker
    try {
      const log = openSync(logPath, 'a', 0o600)
      try {
        worker = spawn(
          process.execPath,
          [
            '--import',
            'tsx',
            import.meta.filename,
            '--apply-staged',
            JSON.stringify(staged),
            installedVersion
          ],
          { cwd: repo, detached: true, stdio: ['ignore', log, log] }
        )
        await new Promise((ready, reject) => {
          worker.once('spawn', ready)
          worker.once('error', reject)
        })
        worker.unref()
        workerPid = worker.pid
      } finally {
        closeSync(log)
      }
    } catch (error) {
      if (!worker?.pid) {
        await discardStagedSOrcaPackage(staged.root).catch(console.warn)
      }
      throw error
    }
  }
  console.log(`Orca is running. ${staged.version} will install after it quits.`)
  if (typeof workerPid === 'number') {
    console.log(`Waiting installer PID: ${workerPid}`)
  }
  console.log(`Installation log: ${logPath}`)
  return workerPid ?? undefined
}

function isStagedForTarget(staged) {
  return (
    staged?.target === app &&
    typeof staged.root === 'string' &&
    dirname(staged.root) === dirname(app) &&
    /^\.sorca-update-[A-Za-z0-9]+$/.test(basename(staged.root))
  )
}

function findQueuedInstaller() {
  const marker = ` --import tsx ${import.meta.filename} --apply-staged `
  const processes = execFileSync('/bin/ps', ['-axww', '-o', 'uid=,pid=,args='], {
    encoding: 'utf8'
  })
  const eligible = processes.split('\n').flatMap((line) => {
    const fields = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)
    if (!fields || Number(fields[1]) !== process.getuid()) {
      return []
    }
    const [, , pid, command] = fields
    const index = command.indexOf(marker)
    if (index === -1 || basename(command.slice(0, index)) !== 'node') {
      return []
    }
    const payload = command.slice(index + marker.length)
    const jsonEnd = payload.lastIndexOf('}') + 1
    try {
      const staged = JSON.parse(payload.slice(0, jsonEnd))
      return isStagedForTarget(staged)
        ? [{ pid: Number(pid), staged, installedVersion: payload.slice(jsonEnd).trim() }]
        : []
    } catch {
      return []
    }
  })
  if (eligible.length > 1) {
    throw new Error('More than one Orca installer is queued. Inspect the installation log.')
  }
  return eligible[0]
}

async function installPackageAndRestart(source, metadata, installedVersion) {
  const details = await lstat(source)
  if (
    !details.isFile() ||
    extname(source).toLowerCase() !== '.dmg' ||
    details.size !== metadata.size ||
    (await fileSha256(source)) !== metadata.sha256
  ) {
    throw new Error('The DMG does not match the development package registered on this Mac.')
  }
  if (installedVersion === metadata.version) {
    console.log(`${metadata.version} is already installed.`)
    return
  }
  const originalPid = isOrcaRunning() ? getRunningMacAppPid(bundleIdentifier, app) : null
  const queued = findQueuedInstaller()
  if (queued) {
    const stagedApp = join(queued.staged.root, 'Orca.app')
    if (
      queued.staged.version !== metadata.version ||
      queued.installedVersion !== installedVersion ||
      (await readInstalledSOrcaVersion(stagedApp)) !== metadata.version
    ) {
      throw new Error('Orca already has a different update queued.')
    }
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', stagedApp])
    console.log(`Reusing waiting installer PID: ${queued.pid}`)
  } else {
    const waitingPid = await installOrQueue(metadata, installedVersion, { source })
    if (!waitingPid) {
      return
    }
  }
  if (isOrcaRunning()) {
    const pid = originalPid ?? getRunningMacAppPid(bundleIdentifier, app)
    requestMacAppQuit(bundleIdentifier, app, pid)
    console.log(`Requested normal quit of Orca PID ${pid} to install ${metadata.version}.`)
  }
}

async function main() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    throw new Error('Orca development installation requires an Apple Silicon Mac')
  }
  const [command, payload, currentVersion] = process.argv.slice(2)
  if (command === '--apply-staged') {
    const staged = JSON.parse(payload)
    if (!isStagedForTarget(staged)) {
      throw new Error('The Orca installation location changed')
    }
    try {
      await installDevelopmentPackage(staged, currentVersion)
    } finally {
      await cleanupLaunchdApplyJob()
    }
    return
  }
  if (command === '--install-package') {
    const metadata = await readSOrcaDevelopmentPackage()
    if (!metadata || !payload) {
      throw new Error('Pass the path to the development DMG registered on this Mac.')
    }
    const installedVersion = await readInstalledSOrcaVersion(app)
    await installPackageAndRestart(resolve(payload), metadata, installedVersion)
    return
  }
  if (command === '--queue-package') {
    const metadata = await readSOrcaDevelopmentPackage()
    if (!metadata || metadata.version !== payload) {
      throw new Error(
        'The requested version does not match the development package registered on this Mac.'
      )
    }
    const installedVersion = await readInstalledSOrcaVersion(app)
    await installOrQueue(metadata, installedVersion, { queueOnly: true })
    return
  }
  if (command !== '--package' && command !== '--install') {
    throw new Error('Use scripts/update-orca-dev --help for local update options.')
  }
  const installedVersion = await readInstalledSOrcaVersion(app)
  await mkdir(sorcaDevelopmentDirectory, { recursive: true, mode: 0o700 })
  const metadata = await createDevelopmentPackage(installedVersion)
  if (command === '--install') {
    await installOrQueue(metadata, installedVersion)
  }
}

await main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
