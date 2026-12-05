import { describe, expect, it } from 'vitest'
import { pathInsideRecycleWorkspace } from './worktree-recycle-path-comparison'

describe('recycle workspace path comparison', () => {
  it('matches macOS system aliases in either direction', () => {
    expect(pathInsideRecycleWorkspace('/private/var/orca/ws', '/var/orca/ws', 'darwin')).toBe(true)
    expect(
      pathInsideRecycleWorkspace(
        '/var/orca/ws',
        '/System/Volumes/Data/private/var/orca/ws/file.txt',
        'darwin'
      )
    ).toBe(true)
    expect(pathInsideRecycleWorkspace('/private/tmp/café', '/tmp/cafe\u0301/file', 'darwin')).toBe(
      true
    )
    expect(pathInsideRecycleWorkspace('/private/etc/orca/ws', '/etc/orca/ws/file', 'darwin')).toBe(
      true
    )
  })

  it('preserves directory boundaries when folding aliases', () => {
    expect(
      pathInsideRecycleWorkspace('/private/var/orca/ws', '/var/orca/ws-next/file', 'darwin')
    ).toBe(false)
    expect(
      pathInsideRecycleWorkspace('/private/var/orca/ws', '/var/orca/ws/../file', 'darwin')
    ).toBe(false)
    expect(
      pathInsideRecycleWorkspace('/var/orca/ws', '/private/variety/orca/ws/file', 'darwin')
    ).toBe(false)
  })

  it('keeps Linux POSIX and Windows drive path semantics', () => {
    expect(pathInsideRecycleWorkspace('/private/var/orca/ws', '/var/orca/ws/file', 'linux')).toBe(
      false
    )
    expect(pathInsideRecycleWorkspace('C:\\Orca\\ws', 'c:/orca/ws/file', 'win32')).toBe(true)
    expect(pathInsideRecycleWorkspace('C:\\Orca\\ws', 'D:\\Orca\\ws\\file', 'win32')).toBe(false)
  })
})
