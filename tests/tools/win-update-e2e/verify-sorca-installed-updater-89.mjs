import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, readdir, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { runProcess } from '@orca/process-host'
import { closeApp, launchInstalledApp } from './app-driver.mjs'

assert.equal(process.env.GITHUB_ACTIONS, 'true')
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
assert.equal(process.env.GITHUB_REF, 'refs/heads/verify/89-windows-update')

const { ORCA_89_DESKTOP: desktop, ORCA_89_PROFILE: profile } = process.env
assert.ok(desktop && profile)
const { version, sha256 } = JSON.parse(await readFile('candidate/identity.json', 'utf8'))
const asset = 'orca-windows-setup.exe'
const path = resolvePath('candidate', asset)
const { size } = await stat(path)
const tag = `v${version}`
const release = {
  tag_name: tag,
  draft: false,
  prerelease: false,
  published_at: new Date().toISOString(),
  assets: [
    { name: asset, state: 'uploaded', size, digest: `sha256:${sha256[asset]}` },
    { name: 'SHA256SUMS.txt', state: 'uploaded', size: 1 }
  ]
}
const origin = 'https://github.com/UnityX103/orca/releases/download/'
const feed = 'https://api.github.com/repos/UnityX103/orca/releases'
const requests = []
const server = createServer((req, res) => {
  requests.push(req.url)
  if (req.url === '/feed') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify([release]))
  } else if (req.url === '/installer') {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': size })
    createReadStream(path).pipe(res)
  } else {
    res.writeHead(404).end()
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const loopback = `http://127.0.0.1:${server.address().port}`
const cli = join(dirname(desktop), 'resources', 'bin', 'orca.exe')
const runCli = (...args) =>
  runProcess({
    program: cli,
    args,
    env: { ...process.env, ORCA_USER_DATA_PATH: profile },
    timeoutMs: 10_000
  }).then(({ stdout }) => stdout.trim())
async function waitFor(description, probe, timeout = 120_000) {
  let last
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try {
      const result = await probe()
      if (result) {
        return result
      }
    } catch (error) {
      last = error
    }
    await setTimeout(200)
  }
  throw new Error(`Timed out waiting for ${description}`, { cause: last })
}

let session
let restarting = false
try {
  session = await launchInstalledApp({ exePath: desktop, userDataDir: profile })
  const { app, page } = session
  assert.equal(
    await page.evaluate(() => window.api.updater.getVersion()),
    process.env.BASELINE_VERSION
  )
  // Electron's main-process requests traverse this app's default session.
  await app.evaluate(
    ({ session }, input) => {
      session.defaultSession.webRequest.onBeforeRequest(
        { urls: [`${input.feed}*`, `${input.origin}*`] },
        ({ url }, callback) => {
          if (url.startsWith(`${input.feed}?`)) {
            callback({ redirectURL: `${input.loopback}/feed` })
          } else if (decodeURIComponent(url) === `${input.origin}${input.tag}/${input.asset}`) {
            callback({ redirectURL: `${input.loopback}/installer` })
          } else {
            callback({})
          }
        }
      )
    },
    { loopback, origin, feed, tag, asset }
  )
  await page.evaluate(() => window.api.updater.check())
  const status = async () => page.evaluate(() => window.api.updater.getStatus())
  const offered = await waitFor('the old client to offer the candidate', async () => {
    const current = await status()
    return current.state === 'available' && current.version === version && current
  })
  console.log(JSON.stringify({ offered, requests }))
  await page.evaluate(() => window.api.updater.download())
  const staged = await waitFor('the old client to finish download', async () => {
    const current = await status()
    return current.state === 'downloaded' && current.version === version && current
  })
  assert.ok(requests.includes('/feed') && requests.includes('/installer'))
  const cacheHash = createHash('sha256').update(profile.toLowerCase()).digest('hex').slice(0, 24)
  const cache = join(tmpdir(), `sorca-updates-${cacheHash}`)
  const attempt = (await readdir(cache)).find((file) => file.startsWith('attempt-'))
  assert.ok(attempt)
  const attemptPath = join(cache, attempt)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(join(attemptPath, asset))) {
    hash.update(chunk)
  }
  assert.equal(hash.digest('hex'), sha256[asset])
  console.log(JSON.stringify({ staged, sha256: sha256[asset] }))

  await app.evaluate(
    (_electron, inherited) => {
      delete process.env.ORCA_BACKGROUND_LAUNCH
      delete process.env.ORCA_E2E_USER_DATA_DIR
      delete process.env.ORCA_E2E_HOME_DIR
      for (const [key, value] of Object.entries(inherited)) {
        if (value === null) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
    },
    { HOME: process.env.HOME ?? null, USERPROFILE: process.env.USERPROFILE ?? null }
  )
  restarting = true
  const [receipt] = await Promise.all([
    waitFor('the installer receipt', async () => {
      for (const file of ['sorca-update-result.txt', 'sorca-update-consumed.txt']) {
        const value = await readFile(join(attemptPath, file), 'utf8').catch(() => '')
        if (value) {
          return value
        }
      }
    }),
    page
      .evaluate(() => window.api.updater.quitAndInstall())
      .catch((error) => {
        if (!page.isClosed()) {
          throw error
        }
      })
  ])
  assert.equal(receipt, 'installed')
  const runtime = await waitFor('the installer-started desktop runtime', async () => {
    const { result } = JSON.parse(await runCli('status', '--json'))
    return (
      result.runtime.appVersion === version &&
      result.runtime.state === 'ready' &&
      result.app.desktopWindowStatus === 'available' &&
      result
    )
  })
  const { result } = JSON.parse(await runCli('repo', 'list', '--json'))
  assert.ok(result.repos.some((repo) => repo.displayName === 'e2e-fixture'))
  const saved = JSON.parse(await readFile(join(profile, 'orca-data.json'), 'utf8'))
  assert.equal(saved.settings.defaultTuiAgent, 'blank')
  assert.equal(saved.settings.telemetry.optedIn, false)
  console.log(
    JSON.stringify({ receipt: 'installed', app: runtime.app, version, repos: result.repos })
  )
} finally {
  server.closeAllConnections()
  server.close()
  if (!restarting) {
    await closeApp(session?.app)
  }
}
