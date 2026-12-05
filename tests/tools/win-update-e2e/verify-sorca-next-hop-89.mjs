import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { runProcess } from '@orca/process-host'
import {
  applySOrcaWindowsPackage,
  clearCompletedSOrcaWindowsUpdates,
  stageSOrcaWindowsPackage
} from '../../../src/main/updater/local-package/sorca-windows-update-package.ts'
import { readWindowsProcessTableFresh } from '../../../src/main/windows/windows-process-table.ts'
import { closeApp, launchInstalledApp, resolveElectronMainPid } from './app-driver.mjs'
import { buildFreshProfile, createSeededRepo, seedFreshProfile } from './onboarding-profile.mjs'

assert.equal(process.env.GITHUB_ACTIONS, 'true')
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
assert.equal(process.env.GITHUB_REF, 'refs/heads/verify/89-windows-update')
const {
  ORCA_89_DESKTOP: desktop,
  ORCA_89_PROFILE: profile,
  ORCA_89_EVIDENCE: evidence
} = process.env
assert.ok(desktop && profile && evidence)
const previous = JSON.parse(await readFile('baseline/identity.json', 'utf8'))
const candidate = JSON.parse(await readFile('candidate/identity.json', 'utf8'))
const installerPath = resolve('candidate/orca-windows-setup.exe')
const cli = join(dirname(desktop), 'resources', 'bin', 'orca.exe')
const projectId = '00000000-0000-4000-8000-00000000e2e0'

async function waitFor(probe, description, timeout = 90_000) {
  const deadline = Date.now() + timeout
  let error
  while (Date.now() < deadline) {
    try {
      const result = await probe()
      if (result) {
        return result
      }
    } catch (cause) {
      error = cause
    }
    await setTimeout(300)
  }
  throw new Error(`Timed out waiting for ${description}`, { cause: error })
}

function runCli(...args) {
  return runProcess({
    program: cli,
    args,
    env: { ...process.env, ORCA_USER_DATA_PATH: profile },
    timeoutMs: 10_000
  }).then(({ stdout }) => stdout.trim())
}

async function attempt(restart, onSpawn) {
  // Isolate the harness's receipt consumer from the application restarted by NSIS.
  const staged = await stageSOrcaWindowsPackage({
    source: { open: async () => createReadStream(installerPath), onProgress: () => {} },
    executable: desktop,
    userDataPath: evidence,
    expected: {
      size: (await stat(installerPath)).size,
      sha256: candidate.sha256['orca-windows-setup.exe']
    },
    version: candidate.version,
    signal: AbortSignal.timeout(120_000)
  })
  const child = await applySOrcaWindowsPackage(
    staged,
    desktop,
    previous.version,
    restart,
    () => true
  )
  assert.ok(child)
  child.ref()
  const exited = once(child, 'exit', { signal: AbortSignal.timeout(210_000) })
  const [[exitCode]] = await Promise.all([exited, onSpawn?.()])
  const receipt = await clearCompletedSOrcaWindowsUpdates(
    evidence,
    exitCode === 0 ? candidate.version : previous.version
  )
  console.log(JSON.stringify({ restart, exitCode, receipt }))
  assert.equal(await clearCompletedSOrcaWindowsUpdates(evidence, previous.version), undefined)
  return { exitCode, outcome: receipt?.outcome, version: receipt?.version }
}

async function verifyLiveDesktop() {
  const { app } = await launchInstalledApp({ exePath: desktop, userDataDir: profile })
  try {
    const pid = await resolveElectronMainPid(app, { allowLauncherFallback: false })
    assert.ok(pid)
    const rows = await readWindowsProcessTableFresh()
    const crashpads = rows.filter(
      (row) => row.ppid === pid && row.command.includes('--type=crashpad-handler')
    )
    console.log(JSON.stringify({ desktopPid: pid, crashpads }))
    return { app, pid, crashpads }
  } catch (error) {
    await closeApp(app)
    throw error
  }
}

if (process.argv[2] === 'block') {
  assert.equal(await runCli('--version'), previous.version)
  const repo = createSeededRepo(process.env.ORCA_89_PROJECT)
  const initial = buildFreshProfile({ repo })
  initial.settings.telemetry.optedIn = false
  seedFreshProfile(profile, initial)
  const live = await verifyLiveDesktop()
  try {
    assert.deepEqual(await attempt(false), {
      exitCode: 2,
      outcome: 'another-instance-running',
      version: candidate.version
    })
    assert.equal(await resolveElectronMainPid(live.app, { allowLauncherFallback: false }), live.pid)
    const rows = await readWindowsProcessTableFresh()
    assert.ok(
      live.crashpads.every((crashpad) =>
        rows.some((row) => row.pid === crashpad.pid && row.ppid === live.pid)
      )
    )
  } finally {
    await closeApp(live.app, 25_000, { allowForceKill: false })
  }

  let late
  try {
    assert.deepEqual(
      await attempt(false, async () => {
        const args = await waitFor(
          () => readFile(join(evidence, 'child-arguments.txt'), 'utf8'),
          'the real NSIS handoff',
          40_000
        )
        console.log(args.trim())
        late = await verifyLiveDesktop()
        await writeFile(join(evidence, 'late-desktop-ready.txt'), String(late.pid))
      }),
      { exitCode: 2, outcome: 'previous-uninstall-failed', version: candidate.version }
    )
    const exits = (await readFile(join(evidence, 'real-child-exits.txt'), 'utf8'))
      .trim()
      .split(/\s+/)
    assert.deepEqual(exits, ['2', '2', '2', '2', '2'])
    assert.equal(await resolveElectronMainPid(late.app, { allowLauncherFallback: false }), late.pid)
    assert.equal(await runCli('--version'), previous.version)
    console.log(`The released candidate's uninstaller preserved late desktop PID ${late.pid}.`)
  } finally {
    if (late) {
      await closeApp(late.app, 25_000, { allowForceKill: false })
    }
  }
} else {
  assert.equal(process.argv[2], 'restart')
  assert.equal(await runCli('--version'), previous.version)
  // This runner provides an isolated desktop for the normal force-run path.
  delete process.env.ORCA_BACKGROUND_LAUNCH
  assert.deepEqual(await attempt(true), {
    exitCode: 0,
    outcome: 'installed',
    version: candidate.version
  })
  assert.equal(await runCli('--version'), candidate.version)
  for (const relative of ['Orca.exe', 'resources/app.asar', 'resources/bin/orca.exe']) {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(join(dirname(desktop), relative))) {
      hash.update(chunk)
    }
    assert.equal(hash.digest('hex'), candidate.sha256[`win-unpacked/${relative}`])
  }
  const status = await waitFor(async () => {
    const { result } = JSON.parse(await runCli('status', '--json'))
    return (
      result.runtime.appVersion === candidate.version &&
      result.runtime.state === 'ready' &&
      result.app.desktopWindowStatus === 'available' &&
      result
    )
  }, 'the installer-started desktop and new runtime')
  const { result } = JSON.parse(await runCli('repo', 'list', '--json'))
  assert.ok(
    result.repos.some((repo) => repo.id === projectId && repo.displayName === 'e2e-fixture')
  )
  const retained = JSON.parse(await readFile(join(profile, 'orca-data.json'), 'utf8'))
  assert.equal(retained.settings.defaultTuiAgent, 'blank')
  assert.equal(retained.settings.telemetry.optedIn, false)
  console.log(JSON.stringify({ app: status.app, runtime: status.runtime, repos: result.repos }))
}
