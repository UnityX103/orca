import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { runProcess, spawnProcess } from '@orca/process-host'

const script = import.meta.filename
const crashpad = '--type=crashpad-handler'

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
  const installer = join(root, 'installer.exe')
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
    await runProcess({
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
    await runProcess({
      program: compiler.path,
      args: [
        '/WX',
        `/DORCA_PROBE_EXE=${installer}`,
        `/DORCA_PROBE_PROCESS_CHECK=${check}`,
        installerFixture
      ],
      env: { ...env, ...compiler.env }
    })
    const bytes = await readFile(installer)
    const expected = {
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex')
    }

    async function spawnOrphan(program, args, stop = stopFile) {
      const { stdout } = await runProcess({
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

    async function attempt(exitCode, outcome) {
      const staged = await stageSOrcaWindowsPackage({
        source: { open: async () => createReadStream(installer), onProgress: () => {} },
        executable: desktop,
        userDataPath: root,
        version: '1.4.290+build.2.1',
        expected,
        signal: AbortSignal.timeout(10_000)
      })
      try {
        const child = await applySOrcaWindowsPackage(
          staged,
          desktop,
          '1.4.290+build.1.1',
          false,
          () => true
        )
        assert.ok(child)
        children.push(child)
        child.ref()
        const [code] = await once(child, 'exit', { signal: AbortSignal.timeout(10_000) })
        assert.deepEqual(
          { code, outcome: await clearCompletedSOrcaWindowsUpdates(root) },
          { code: exitCode, outcome }
        )
        assert.equal(await clearCompletedSOrcaWindowsUpdates(root), undefined)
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
    const liveParentExited = once(liveParent, 'exit')
    liveParent.kill()
    await liveParentExited

    const overrideStopFile = join(root, 'stop-overridden-type')
    const overridden = await spawnOrphan(desktop, [crashpad, '/type='], overrideStopFile)
    await attempt(2, 'another-instance-running')
    assert.ok(isAlive(overridden), 'An overridden process type cannot prove crashpad identity')
    await writeFile(overrideStopFile, '')
    await waitForExit(overridden)

    await attempt(0, 'installed')
    assert.ok(!isAlive(orphan), 'Only the matching orphan should have exited')
    assert.ok(isAlive(sibling), 'A matching orphan in a different directory must survive')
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
