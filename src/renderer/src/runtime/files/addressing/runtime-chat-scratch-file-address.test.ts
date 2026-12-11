import { expect, it } from 'vitest'
import { chatScratchFileAddress } from './runtime-chat-scratch-file-address'

it('addresses a Windows chat scratch file with the host’s native separators', () => {
  const folder = 'C:/Users/owner/AppData/Roaming/orca/chat-scratch/0123456789abcdef0123456789abcdef'
  expect(chatScratchFileAddress(`${folder}/captures/clip.mp4`)).toEqual({
    root: folder,
    worktreeSelector: `path:${folder.replaceAll('/', '\\')}`,
    relativePath: 'captures/clip.mp4'
  })
})
