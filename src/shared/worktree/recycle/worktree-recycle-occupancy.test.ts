import { describe, expect, it } from 'vitest'
import {
  readWorktreeRecycleHostOccupancy,
  WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND
} from './worktree-recycle-occupancy'

const validToken = 'a'.repeat(64)

describe('readWorktreeRecycleHostOccupancy', () => {
  it('accepts valid terminable occupancy payloads with a 64-hex approval token', () => {
    const parsed = readWorktreeRecycleHostOccupancy({
      kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
      path: '/Users/xpy/orca/workspaces/mida2025/PCXPV3',
      processes: [
        { pid: 51656, name: 'dotnet' },
        { pid: 84580, name: 'node' }
      ],
      canTerminate: true,
      approvalToken: validToken
    })
    expect(parsed).toEqual({
      kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
      path: '/Users/xpy/orca/workspaces/mida2025/PCXPV3',
      processes: [
        { pid: 51656, name: 'dotnet' },
        { pid: 84580, name: 'node' }
      ],
      canTerminate: true,
      approvalToken: validToken
    })
  })

  it('accepts valid manual-only occupancy payloads without an approval token', () => {
    const parsed = readWorktreeRecycleHostOccupancy({
      kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
      path: 'C:\\workspaces\\demo',
      processes: [],
      canTerminate: false
    })
    expect(parsed).toEqual({
      kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
      path: 'C:\\workspaces\\demo',
      processes: [],
      canTerminate: false
    })
  })

  it('rejects malformed payloads, leaked command fields, duplicate PIDs, and mismatched token rules', () => {
    expect(
      readWorktreeRecycleHostOccupancy({
        kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
        path: '/w',
        processes: [{ pid: 100, name: 'node', command: 'node --secret=123' }],
        canTerminate: true,
        approvalToken: validToken
      })
    ).toBeNull()

    expect(
      readWorktreeRecycleHostOccupancy({
        kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
        path: '/w',
        processes: [{ pid: 100, name: 'node' }],
        canTerminate: true
      })
    ).toBeNull()

    expect(
      readWorktreeRecycleHostOccupancy({
        kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
        path: '/w',
        processes: [],
        canTerminate: true,
        approvalToken: validToken
      })
    ).toBeNull()

    expect(
      readWorktreeRecycleHostOccupancy({
        kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
        path: '/w',
        processes: [{ pid: 100, name: 'node' }],
        canTerminate: false,
        approvalToken: validToken
      })
    ).toBeNull()

    expect(
      readWorktreeRecycleHostOccupancy({
        kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
        path: '/w',
        processes: [
          { pid: 100, name: 'node' },
          { pid: 100, name: 'node' }
        ],
        canTerminate: true,
        approvalToken: validToken
      })
    ).toBeNull()

    expect(
      readWorktreeRecycleHostOccupancy({
        kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
        path: '/w',
        processes: [{ pid: 0, name: 'node' }],
        canTerminate: false
      })
    ).toBeNull()

    expect(
      readWorktreeRecycleHostOccupancy({
        kind: 'other_kind',
        path: '/w',
        processes: [],
        canTerminate: false
      })
    ).toBeNull()
  })
})
