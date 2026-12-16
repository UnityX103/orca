import { describe, expect, it } from 'vitest'
import { isRecycleCheckoutMarkerStampStale } from './worktree-recycle-git'

describe('isRecycleCheckoutMarkerStampStale', () => {
  const orcaCreatedAt = 1_796_633_476_739
  const originalTime = orcaCreatedAt - 60_000
  const laterTime = orcaCreatedAt + 600_000

  it('ignores Windows NTFS metadata-only ctime drift while still rejecting newer birth or mtime', () => {
    const ntfsCtimeDrift = {
      isFile: () => true,
      birthtimeMs: originalTime,
      mtimeMs: originalTime,
      ctimeMs: laterTime
    }
    expect(isRecycleCheckoutMarkerStampStale(ntfsCtimeDrift, orcaCreatedAt, 'win32')).toBe(false)
    expect(isRecycleCheckoutMarkerStampStale(ntfsCtimeDrift, orcaCreatedAt, 'darwin')).toBe(true)
    expect(isRecycleCheckoutMarkerStampStale(ntfsCtimeDrift, orcaCreatedAt, 'linux')).toBe(true)

    expect(
      isRecycleCheckoutMarkerStampStale(
        { isFile: () => true, birthtimeMs: originalTime, mtimeMs: laterTime, ctimeMs: laterTime },
        orcaCreatedAt,
        'win32'
      )
    ).toBe(true)
    expect(
      isRecycleCheckoutMarkerStampStale(
        {
          isFile: () => true,
          birthtimeMs: laterTime,
          mtimeMs: originalTime,
          ctimeMs: originalTime
        },
        orcaCreatedAt,
        'win32'
      )
    ).toBe(true)
    expect(
      isRecycleCheckoutMarkerStampStale(
        {
          isFile: () => false,
          birthtimeMs: originalTime,
          mtimeMs: originalTime,
          ctimeMs: originalTime
        },
        orcaCreatedAt,
        'win32'
      )
    ).toBe(true)
  })
})
