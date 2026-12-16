import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createPromptStashEntry,
  deletePromptStashEntry,
  deletePromptStashScope,
  importPromptStashScopes,
  listAllPromptStashes,
  listPromptStash,
  setPromptStashStorePathForTests,
  takePromptStashEntry,
  updatePromptStashEntry
} from './prompt-stash-store'
import { PROMPT_STASH_IMAGE_SUBFOLDER } from '../../../shared/native-chat/prompt-stash/prompt-stash-types'
import { NATIVE_CHAT_PASTE_FOLDER } from '../../../shared/native-chat/input/composer/native-chat-paste-folder'

let tempDir = ''

vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({
    getPath: (name: string) => (name === 'userData' ? tempDir : os.tmpdir())
  })
}))

beforeEach(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-prompt-stash-test-'))
  setPromptStashStorePathForTests(path.join(tempDir, 'native-chat-prompt-stash.json'))
})

afterEach(async () => {
  setPromptStashStorePathForTests(null)
  if (tempDir) {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

describe('host prompt-stash store', () => {
  it('isolates stashes by workspace and execution host and survives reload', async () => {
    await createPromptStashEntry({
      workspaceId: 'ws-a',
      draft: { text: 'Video note A', images: [] },
      source: { kind: 'video-notes', mediaPath: 'videos/a.mp4', noteCount: 2 }
    })
    await createPromptStashEntry({
      workspaceId: 'ws-b',
      draft: { text: 'Video note B', images: [] }
    })
    await createPromptStashEntry({
      workspaceId: 'ws-a',
      executionHostId: 'ssh:box',
      draft: { text: 'Remote A', images: [] }
    })

    // Simulate restart by resetting in-memory cache against the same file.
    setPromptStashStorePathForTests(path.join(tempDir, 'native-chat-prompt-stash.json'))

    const localA = await listPromptStash('ws-a')
    const localB = await listPromptStash('ws-b')
    const sshA = await listPromptStash('ws-a', 'ssh:box')
    expect(localA.map((e) => e.draft.text)).toEqual(['Video note A'])
    expect(localA[0]?.source).toEqual({
      kind: 'video-notes',
      mediaPath: 'videos/a.mp4',
      noteCount: 2
    })
    expect(localB.map((e) => e.draft.text)).toEqual(['Video note B'])
    expect(sshA.map((e) => e.draft.text)).toEqual(['Remote A'])
    expect((await listAllPromptStashes()).length).toBe(3)
  })

  it('edits entries, preserves taken images, and cleans up deleted prompt-stash images only', async () => {
    const stashImgDir = path.join(
      tempDir,
      NATIVE_CHAT_PASTE_FOLDER,
      PROMPT_STASH_IMAGE_SUBFOLDER,
      'u1'
    )
    const externalImgPath = path.join(tempDir, 'external.png')
    await fs.mkdir(stashImgDir, { recursive: true })
    const img1 = path.join(stashImgDir, 'frame-1.png')
    const img2 = path.join(stashImgDir, 'frame-2.png')
    await fs.writeFile(img1, 'png1')
    await fs.writeFile(img2, 'png2')
    await fs.writeFile(externalImgPath, 'ext')

    const created = await createPromptStashEntry({
      workspaceId: 'ws-1',
      id: 'entry-1',
      draft: {
        text: 'Initial',
        images: [
          { id: 'i1', path: img1 },
          { id: 'i2', path: img2 },
          { id: 'ext', path: externalImgPath }
        ]
      }
    })
    expect(created.ok).toBe(true)

    const updated = await updatePromptStashEntry({
      workspaceId: 'ws-1',
      entryId: 'entry-1',
      draft: {
        text: 'Edited text',
        images: [
          { id: 'i1', path: img1 },
          { id: 'ext', path: externalImgPath }
        ]
      }
    })
    expect(updated.ok).toBe(true)
    if (updated.ok) {
      expect(updated.entry.draft.text).toBe('Edited text')
      expect(updated.entry.updatedAt).toBeTypeOf('number')
    }
    // Wait a tick for async cleanup of removed stash image img2.
    await new Promise((r) => setTimeout(r, 30))
    await expect(fs.stat(img2)).rejects.toThrow()
    await expect(fs.stat(img1)).resolves.toBeDefined()
    await expect(fs.stat(externalImgPath)).resolves.toBeDefined()

    // Take must NOT delete img1 because the composer will send it.
    const taken = await takePromptStashEntry({ workspaceId: 'ws-1', entryId: 'entry-1' })
    expect(taken.entry?.draft.text).toBe('Edited text')
    await new Promise((r) => setTimeout(r, 30))
    await expect(fs.stat(img1)).resolves.toBeDefined()

    // Delete entry removes its prompt-stash image, never external paths.
    await createPromptStashEntry({
      workspaceId: 'ws-1',
      id: 'entry-2',
      draft: {
        text: 'To delete',
        images: [
          { id: 'i1', path: img1 },
          { id: 'ext', path: externalImgPath }
        ]
      }
    })
    const deleted = await deletePromptStashEntry({ workspaceId: 'ws-1', entryId: 'entry-2' })
    expect(deleted.deleted).toBe(true)
    await new Promise((r) => setTimeout(r, 30))
    await expect(fs.stat(img1)).rejects.toThrow()
    await expect(fs.stat(externalImgPath)).resolves.toBeDefined()
  })

  it('deduplicates imports and purges workspace scope on removal', async () => {
    const first = await importPromptStashScopes([
      {
        workspaceId: 'ws-mig',
        entries: [{ id: 'm1', createdAt: 100, draft: { text: 'one', images: [] } }]
      }
    ])
    const second = await importPromptStashScopes([
      {
        workspaceId: 'ws-mig',
        entries: [
          { id: 'm1', createdAt: 100, draft: { text: 'one', images: [] } },
          { id: 'm2', createdAt: 200, draft: { text: 'two', images: [] } }
        ]
      }
    ])
    expect(first.imported).toBe(1)
    expect(second.imported).toBe(1)
    expect((await listPromptStash('ws-mig')).map((e) => e.id)).toEqual(['m2', 'm1'])

    const removed = await deletePromptStashScope({ workspaceId: 'ws-mig' })
    expect(removed.deleted).toBe(2)
    expect(await listPromptStash('ws-mig')).toEqual([])
  })
})
