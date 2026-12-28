import { execFileSync } from 'node:child_process'
import { resolvePnpmCliInvocation } from '../../tool-invocation/pnpm-cli-invocation.mjs'

if (!process.argv.includes('--check')) {
  throw new Error('xterm is now vendored in src/packages/xterm. Only --check is supported.')
}

const { command, prefixArgs, shell } = resolvePnpmCliInvocation()
for (const script of ['check:upstream-build', 'test']) {
  execFileSync(command, [...prefixArgs, '--dir', 'src/packages/xterm/', 'run', script], {
    shell,
    stdio: 'inherit',
    windowsHide: true
  })
}
