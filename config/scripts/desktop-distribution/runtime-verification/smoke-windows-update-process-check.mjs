import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { runProcess, spawnProcess } from '@orca/process-host'

const script = import.meta.filename
const crashpad = '--type=crashpad-handler'
const installedVersion = '1.4.290+build.1.1'
const offeredVersion = '1.4.290+build.2.1'

if (process.argv[2] === '--spawn-orphan') {
  const child = spawnProcess({
    program: process.argv[3],
    args: process.argv.slice(4),
    detached: true,
    stdio: 'ignore'
  })
  await once(child, 'spawn')
  console.log(child.pid)
  child.unref()
} else {
  const [makensis] = process.argv.slice(2)
  await verifyProcessCheck(makensis ? { path: makensis } : await resolveCompiler())
}

async function resolveCompiler() {
  const require = createRequire(import.meta.url)
  const requireFromBuilder = createRequire(require.resolve('electron-builder'))
  const { getMakeNsisPath } = requireFromBuilder('app-builder-lib/out/toolsets/windows')
  return getMakeNsisPath()
}

async function runChecked(label, spec) {
  const result = await runProcess(spec)
  assert.equal(
    result.timedOut,
    false,
    `${label} timed out:\n${result.stdout}\n${result.stderr}`.trim()
  )
  assert.equal(
    result.code,
    0,
    `${label} exited with code ${result.code} (signal ${result.signal}):\n${result.stdout}\n${result.stderr}`.trim()
  )
  return result
}

async function verifyProcessCheck(compiler) {
  const {
    applySOrcaWindowsPackage,
    clearCompletedSOrcaWindowsUpdates,
    discardSOrcaWindowsPackage,
    stageSOrcaWindowsPackage
  } = await import('../../../../src/main/updater/local-package/sorca-windows-update-package.ts')
  const root = await mkdtemp(join(tmpdir(), 'orca-update-process-check-'))
  const localAppData = process.env.LOCALAPPDATA
  const targetDir = join(root, 'Programs', 'orca')
  const siblingDir = join(root, 'Programs', 'orca-other')
  const lockDir = join(root, 'Orca')
  const lockFile = join(lockDir, 'install.lock')
  const installer = join(root, 'installer.exe')
  const uninstaller = join(root, 'old-uninstaller.exe')
  const desktop = join(targetDir, 'Orca.exe')
  const other = join(siblingDir, 'Orca.exe')
  const stopFile = join(root, 'stop-fixtures')
  const probe = './windows-update-process-probe'
  const nativeFixture = fileURLToPath(new URL(`${probe}.cs`, import.meta.url))
  const installerFixture = fileURLToPath(new URL(`${probe}.nsi`, import.meta.url))
  const check = fileURLToPath(new URL('../../../nsis/orca-process-check.nsh', import.meta.url))
  const env = {
    ...process.env,
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_PROBE_STOP_FILE: stopFile
  }
  const children = []
  const orphans = []
  try {
    assert.ok(process.env.SystemRoot)
    process.env.LOCALAPPDATA = root
    await mkdir(targetDir, { recursive: true })
    await mkdir(siblingDir)
    await writeFile(join(targetDir, 'Uninstall Orca.exe'), '')
    await runChecked('csc.exe', {
      program: join(
        process.env.SystemRoot,
        'Microsoft.NET',
        'Framework64',
        'v4.0.30319',
        'csc.exe'
      ),
      args: ['/nologo', '/platform:x64', '/target:winexe', `/out:${desktop}`, nativeFixture],
      env
    })
    await copyFile(desktop, other)
    for (const { output, definitions } of [
      { output: installer, definitions: [] },
      { output: uninstaller, definitions: ['/DBUILD_UNINSTALLER'] }
    ]) {
      await runChecked(`makensis (${output})`, {
        program: compiler.path,
        args: [
          '/WX',
          `/DORCA_PROBE_EXE=${output}`,
          `/DORCA_PROBE_PROCESS_CHECK=${check}`,
          `/DORCA_INSTALL_LOCK_DIR=${lockDir}`,
          ...definitions,
          installerFixture
        ],
        env: { ...env, ...compiler.env }
      })
    }
    const bytes = await readFile(installer)
    const expected = {
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex')
    }

    async function spawnOrphan(program, args, stop = stopFile) {
      const { stdout } = await runChecked('spawn-orphan', {
        program: process.execPath,
        args: [script, '--spawn-orphan', program, ...args],
        env: { ...env, ORCA_PROBE_STOP_FILE: stop }
      })
      const pid = Number(stdout.trim())
      assert.ok(Number.isSafeInteger(pid) && pid > 0)
      orphans.push(pid)
      assert.ok(isAlive(pid), 'The parent exited and left a live fixture')
      return pid
    }

    function stage(version = offeredVersion) {
      return stageSOrcaWindowsPackage({
        source: { open: async () => createReadStream(installer), onProgress: () => {} },
        executable: desktop,
        userDataPath: root,
        version,
        expected,
        signal: AbortSignal.timeout(10_000)
      })
    }

    const consume = () => clearCompletedSOrcaWindowsUpdates(root, installedVersion)
    async function attempt(exitCode, outcome) {
      const staged = await stage()
      try {
        const child = await applySOrcaWindowsPackage(
          staged,
          desktop,
          installedVersion,
          false,
          () => true
        )
        assert.ok(child)
        children.push(child)
        child.ref()
        const [code] = await once(child, 'exit', { signal: AbortSignal.timeout(10_000) })
        assert.deepEqual(
          { code, receipt: await consume() },
          { code: exitCode, receipt: { outcome, version: offeredVersion } }
        )
        assert.equal(await consume(), undefined)
        await assert.rejects(stat(lockFile), { code: 'ENOENT' })
      } finally {
        await discardSOrcaWindowsPackage(staged.root).catch(console.warn)
      }
    }

    const sibling = await spawnOrphan(other, [crashpad])
    const orphan = await spawnOrphan(desktop, [crashpad])
    const running = spawnProcess({ program: desktop, args: ['--desktop'], env, stdio: 'ignore' })
    children.push(running)
    await once(running, 'spawn')
    await attempt(2, 'another-instance-running')
    assert.ok(isAlive(running.pid), 'The running desktop must survive')
    assert.ok(isAlive(orphan), 'The installer should not terminate anything during a blocked pass')
    const exited = once(running, 'exit')
    running.kill()
    await exited

    const liveParent = spawnProcess({ program: desktop, args: [crashpad], env, stdio: 'ignore' })
    children.push(liveParent)
    await once(liveParent, 'spawn')
    await attempt(2, 'another-instance-running')
    assert.ok(isAlive(liveParent.pid), 'A crashpad-shaped process with a live parent must survive')
    assert.ok(isAlive(orphan), 'The live parent must prevent orphan cleanup')
    const liveParentExited = once(liveParent, 'exit')
    liveParent.kill()
    await liveParentExited

    const overrideStopFile = join(root, 'stop-overridden-type')
    const overridden = await spawnOrphan(desktop, [crashpad, '/type='], overrideStopFile)
    await attempt(2, 'another-instance-running')
    assert.ok(isAlive(overridden), 'An overridden process type cannot prove crashpad identity')
    assert.ok(isAlive(orphan), 'An uncertain process type must prevent orphan cleanup')
    await writeFile(overrideStopFile, '')
    await waitForExit(overridden)

    const second = await spawnOrphan(desktop, [crashpad])
    const third = await spawnOrphan(desktop, [crashpad])
    await attempt(2, 'another-instance-running')
    assert.equal([orphan, second, third].filter(isAlive).length, 1, 'Cleanup budget is two')
    await attempt(0, 'installed')
    assert.equal(
      [orphan, second, third].filter(isAlive).length,
      0,
      'Retry removes the remaining orphan'
    )
    assert.ok(isAlive(sibling), 'A matching orphan in a different directory must survive')

    const lateReady = join(root, 'late-process-ready')
    const lateStop = join(root, 'late-process-stop')
    process.env.ORCA_PROBE_READY_FILE = lateReady
    process.env.ORCA_PROBE_UNINSTALLER = uninstaller
    process.env.ORCA_PROBE_STOP_FILE = lateStop
    try {
      await attempt(2, 'previous-uninstall-failed')
      const latePid = Number(await readFile(lateReady, 'utf8'))
      orphans.push(latePid)
      assert.ok(isAlive(latePid), 'Uninstaller must preserve the late desktop')
      await writeFile(lateStop, '')
      await waitForExit(latePid)
    } finally {
      delete process.env.ORCA_PROBE_READY_FILE
      delete process.env.ORCA_PROBE_UNINSTALLER
      delete process.env.ORCA_PROBE_STOP_FILE
      await writeFile(lateStop, '')
    }
    await attempt(0, 'installed')

    async function writeReceipt(version, outcome) {
      const staged = await stage(version)
      const path = join(staged.root, 'sorca-update-result.txt')
      await writeFile(path, outcome)
      return { ...staged, path }
    }

    const legacy = await writeReceipt(offeredVersion, 'another-instance-running')
    await rm(join(legacy.root, 'sorca-update-version.txt'))
    assert.deepEqual(await consume(), { outcome: 'another-instance-running', version: undefined })
    const stale = await writeReceipt(installedVersion, 'another-instance-running')
    assert.equal(await consume(), undefined)
    await assert.rejects(stat(stale.root), { code: 'ENOENT' })

    const older = await writeReceipt(offeredVersion, 'another-instance-running')
    const locked = await writeReceipt(offeredVersion, 'previous-uninstall-failed')
    const yesterday = new Date(Date.now() - 60_000)
    await utimes(older.path, yesterday, yesterday)
    const lockReady = join(root, 'lock-ready')
    const lockStop = join(root, 'lock-stop')
    const locker = spawnProcess({
      program: other,
      args: [],
      env: {
        ...env,
        ORCA_PROBE_LOCK_FILE: locked.installer,
        ORCA_PROBE_READY_FILE: lockReady,
        ORCA_PROBE_STOP_FILE: lockStop
      },
      stdio: 'ignore'
    })
    children.push(locker)
    await waitForFile(lockReady)
    assert.deepEqual(await consume(), {
      outcome: 'previous-uninstall-failed',
      version: offeredVersion
    })
    await stat(locked.installer)
    await stat(join(locked.root, 'sorca-update-consumed.txt'))
    assert.equal(await consume(), undefined, 'A locked installer cannot duplicate a receipt')
    const lockExited = once(locker, 'exit')
    await writeFile(lockStop, '')
    await lockExited
    assert.equal(await consume(), undefined)
    await assert.rejects(stat(locked.root), { code: 'ENOENT' })
    console.log('Windows deferred-update process check passed')
  } finally {
    if (localAppData === undefined) {
      delete process.env.LOCALAPPDATA
    } else {
      process.env.LOCALAPPDATA = localAppData
    }
    await writeFile(stopFile, '')
    await writeFile(join(root, 'stop-overridden-type'), '')
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit')
        child.kill()
        await exited
      }
    }
    await Promise.all(orphans.map(waitForExit))
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}

async function waitForFile(path) {
  for (let i = 0; i < 50; i++) {
    if (await stat(path).catch(() => null)) {
      return
    }
    await setTimeout(100)
  }
  assert.fail(`Fixture did not write ${path}`)
}

async function waitForExit(pid) {
  for (let i = 0; i < 20 && isAlive(pid); i++) {
    await setTimeout(100)
  }
  assert.ok(!isAlive(pid), `Fixture process ${pid} did not exit`)
}

function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error.code === 'ESRCH') {
      return false
    }
    throw error
  }
}
