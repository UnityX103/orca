import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runProcess } from '@orca/process-host'
import { describe, expect, it } from 'vitest'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
import { resolveExternalEditorLaunchSpec } from './external-editor-launch'
import { withLocalVsCodeFileContext } from './vscode-file-launch'

describe('VS Code workspace file launch', () => {
  it.runIf(process.platform === 'win32')(
    'keeps both encoded paths and the position through a Windows CLI shim',
    async () => {
      const fixtures = await mkdtemp(join(tmpdir(), 'orca-vscode-'))
      try {
        const root = join(fixtures, '中文 folder')
        const filePath = join(root, 'a b.txt')
        const shim = join(fixtures, 'code.cmd')
        const probe = join(fixtures, 'argv.cjs')
        await mkdir(root)
        await writeFile(filePath, 'fixture')
        await writeFile(probe, 'console.log(JSON.stringify(process.argv.slice(2)))')
        await writeFile(shim, `@echo off\r\n"${process.execPath}" "${probe}" %*\r\n`)

        const spec = await withLocalVsCodeFileContext(
          resolveExternalEditorLaunchSpec(shim, filePath),
          filePath,
          { ownerHostId: 'local', workspaceRoot: root, position: { line: 42, column: 7 } }
        )
        const result = await runProcess({
          program: spec.spawnCmd,
          args: spec.spawnArgs,
          timeoutMs: 10_000
        })
        const baseUri = pathToFileURL(fixtures).href
        expect(result.code).toBe(0)
        expect(JSON.parse(result.stdout)).toEqual([
          '--new-window',
          `--folder-uri=${baseUri}/%E4%B8%AD%E6%96%87%20folder`,
          '--goto',
          `--file-uri=${baseUri}/%E4%B8%AD%E6%96%87%20folder/a%20b.txt:42:7`
        ])
      } finally {
        removeTreeSync(fixtures)
      }
    }
  )

  it('does not attach a workspace when a directory link leads outside it', async () => {
    const fixtures = await mkdtemp(join(tmpdir(), 'orca-vscode-'))
    try {
      const root = join(fixtures, 'workspace')
      const outside = join(fixtures, 'outside')
      const link = join(root, 'link')
      await mkdir(root)
      await mkdir(outside)
      await writeFile(join(outside, 'file.txt'), 'fixture')
      await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
      const filePath = join(link, 'file.txt')

      const spec = await withLocalVsCodeFileContext(
        resolveExternalEditorLaunchSpec('code', filePath),
        filePath,
        { ownerHostId: 'local', workspaceRoot: root }
      )
      expect(spec.spawnArgs).toEqual([filePath])
    } finally {
      removeTreeSync(fixtures)
    }
  })
})
