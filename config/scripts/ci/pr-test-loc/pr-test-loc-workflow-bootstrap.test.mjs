import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const projectDir = resolve(import.meta.dirname, '../../../..')
const step = parse(readFileSync(join(projectDir, '.github/workflows/pr-test-loc.yml'), 'utf8')).jobs
  .loc.steps[0]
const SCRIPTS = ['pr-test-loc-table.mjs', 'pr-test-loc-summary.mjs']
const tempDirs = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

// `gh api --jq .content` emits the Contents API's wrapped base64 string.
const STUB_GH = `#!/usr/bin/env bash
for arg in "$@"; do
  case "$arg" in repos/*) script="\${arg##*/scripts/}";; esac
done
cat "$STUB_GH_DIR/$script.stdout" || exit 1
if [ -f "$STUB_GH_DIR/$script.stderr" ]; then cat "$STUB_GH_DIR/$script.stderr" >&2; exit 1; fi
`

const STUB_FETCH = `
const replies = [
  { body: [{ filename: 'src/a.ts', additions: 2, deletions: 0 }] },
  { body: { body: '' } },
  { body: {} }
]
globalThis.fetch = async () => {
  const next = replies.shift()
  return new Response(JSON.stringify(next.body), { status: 200 })
}
`

const trustedSource = (script) => readFileSync(join(projectDir, '.github/scripts', script))
const trustedPayload = (script) =>
  trustedSource(script)
    .toString('base64')
    .replace(/.{1,60}/g, '$&\n')

function runBootstrap(overrides = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pr-test-loc-bootstrap-')))
  tempDirs.push(dir)
  const stubDir = join(dir, 'gh')
  const binDir = join(dir, 'bin')
  const runnerTemp = join(dir, 'runner-temp')
  for (const path of [stubDir, binDir, runnerTemp]) {
    mkdirSync(path)
  }
  writeFileSync(join(binDir, 'gh'), STUB_GH)
  chmodSync(join(binDir, 'gh'), 0o755)
  writeFileSync(join(dir, 'stub-fetch.mjs'), STUB_FETCH)
  writeFileSync(join(dir, 'step.sh'), step.run)
  writeFileSync(join(dir, 'summary.md'), '')
  for (const script of SCRIPTS) {
    const response = overrides[script]
    writeFileSync(join(stubDir, `${script}.stdout`), response?.stdout ?? trustedPayload(script))
    if (response?.stderr != null) {
      writeFileSync(join(stubDir, `${script}.stderr`), response.stderr)
    }
  }
  const result = spawnSync(
    'bash',
    ['--noprofile', '--norc', '-eo', 'pipefail', join(dir, 'step.sh')],
    {
      encoding: 'utf8',
      env: {
        PATH: `${binDir}:${process.env.PATH}`,
        ...step.env,
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_TOKEN: 't',
        GH_TOKEN: 't',
        PR_NUMBER: '7',
        TRUSTED_REF: 'main',
        RUNNER_TEMP: runnerTemp,
        GITHUB_STEP_SUMMARY: join(dir, 'summary.md'),
        NODE_OPTIONS: `--import ${pathToFileURL(join(dir, 'stub-fetch.mjs')).href}`,
        STUB_GH_DIR: stubDir
      }
    }
  )
  return { ...result, runnerTemp }
}

// Imports this module in a child faked as win32 with no bash on PATH, vitest stubbed to record collection,
// and every child_process entry point trapped: collection must skip the suite without spawning anything.
const COLLECTION_PRELOAD = `
import { createRequire, registerHooks, syncBuiltinESMExports } from 'node:module'
const require = createRequire(import.meta.url)
const childProcess = require('node:child_process')
globalThis.__spawns = []
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  childProcess[name] = (...args) => {
    globalThis.__spawns.push(name + ' ' + String(args[0]))
    throw new Error(name + ' called during collection')
  }
}
syncBuiltinESMExports()
Object.defineProperty(process, 'platform', { value: 'win32' })
const vitestStub = \`
const suites = (globalThis.__suites = [])
const record = (name, skipped, factory) => {
  suites.push({ name, skipped })
  factory?.()
}
const it = () => {}
it.each = () => () => {}
const describe = (name, factory) => record(name, false, factory)
describe.skipIf = (condition) => (name, factory) => record(name, Boolean(condition), factory)
export { describe, it }
export const afterEach = () => {}
export const expect = () => {}
\`
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'vitest') {
      return { url: 'data:text/javascript,' + encodeURIComponent(vitestStub), shortCircuit: true }
    }
    return nextResolve(specifier, context)
  }
})
`

it('collects on win32 without bash by skipping the suite and spawning nothing', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pr-test-loc-collection-')))
  tempDirs.push(dir)
  const emptyPath = join(dir, 'no-bash')
  mkdirSync(emptyPath)
  writeFileSync(join(dir, 'preload.mjs'), COLLECTION_PRELOAD)
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      pathToFileURL(join(dir, 'preload.mjs')).href,
      '--input-type=module',
      '-e',
      'await import(process.argv[1]); console.log(JSON.stringify({ spawns: globalThis.__spawns, suites: globalThis.__suites }))',
      import.meta.url
    ],
    { encoding: 'utf8', env: { PATH: emptyPath } }
  )
  expect(result.stderr).toBe('')
  expect(result.status).toBe(0)
  const collected = JSON.parse(result.stdout)
  expect(collected.spawns).toEqual([])
  expect(collected.suites).toContainEqual({ name: 'pr-test-loc workflow bootstrap', skipped: true })
})

describe.skipIf(process.platform === 'win32')('pr-test-loc workflow bootstrap', () => {
  it('decodes both trusted scripts byte-for-byte and runs the summary', () => {
    const result = runBootstrap()
    expect(result.status).toBe(0)
    for (const script of SCRIPTS) {
      expect(readFileSync(join(result.runnerTemp, script))).toEqual(trustedSource(script))
    }
    expect(result.stdout).toContain('Updated LoC header on PR #7.')
  })

  const failures = SCRIPTS.flatMap((script) => [
    [
      script,
      'permission error',
      { stdout: '', stderr: 'gh: Resource not accessible (HTTP 403)\n' }
    ],
    [script, 'rate limit', { stdout: '', stderr: 'gh: API rate limit exceeded (HTTP 429)\n' }],
    [script, 'failed transfer with decodable bytes', { stderr: 'gh: unexpected EOF\n' }],
    [script, 'invalid base64 after decodable bytes', { stdout: `${trustedPayload(script)}!\n` }]
  ])

  it.each(failures)('loading %s: %s fails before publishing', (script, _label, response) => {
    const result = runBootstrap({ [script]: response })
    expect(result.status).toBe(1)
    expect(result.stdout).not.toContain('Updated LoC header')
    if (script === SCRIPTS[0]) {
      expect(existsSync(join(result.runnerTemp, SCRIPTS[1]))).toBe(false)
    }
  })

  it.each(SCRIPTS)('loading %s: empty output does not publish counts', (script) => {
    const result = runBootstrap({ [script]: { stdout: '' } })
    expect(result.stdout).not.toContain('Updated LoC header')
  })
})
