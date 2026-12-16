import { describe, expect, it } from 'vitest'
import { parseDeclaredRecyclePaths, parseRecycleManifest } from './worktree-recycle-path-rules'

describe('worktree recycle path rules limit', () => {
  it('accepts up to 500 entries per list and rejects 501', () => {
    const keep = Array.from({ length: 500 }, (_, i) => `keep-${i}`)
    const clean = Array.from({ length: 500 }, (_, i) => `clean-${i}`)

    const manifest = parseRecycleManifest(JSON.stringify({ keep, clean }))
    expect(manifest.keep).toHaveLength(500)
    expect(manifest.clean).toHaveLength(500)

    const declared = parseDeclaredRecyclePaths({ keep, clean })
    expect(declared.keep).toHaveLength(500)
    expect(declared.clean).toHaveLength(500)

    expect(() =>
      parseRecycleManifest(JSON.stringify({ keep: [...keep, 'keep-500'], clean: [] }))
    ).toThrow(/500/)
    expect(() => parseDeclaredRecyclePaths({ keep: [], clean: [...clean, 'clean-500'] })).toThrow(
      /500/
    )
  })
})
