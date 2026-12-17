import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND } from '../../../../../../shared/worktree/recycle/worktree-recycle-occupancy'
import { WorktreeRecycleOccupancyDialog } from './WorktreeRecycleOccupancyDialog'

const noop = () => {}

export const occupied = defineFixture({
  width: 640,
  render: () => (
    <WorktreeRecycleOccupancyDialog
      open
      promptKey="local::repo-1::PCXPV3::inst-1"
      workspaceLabel="PCXPV3"
      occupancy={{
        kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
        path: '/Users/xpy/orca/workspaces/mida2025/PCXPV3',
        processes: [
          { pid: 51656, name: 'dotnet' },
          { pid: 84580, name: 'node' }
        ],
        canTerminate: true,
        approvalToken: 'a'.repeat(64)
      }}
      busyAction={null}
      error=""
      onCancel={noop}
      onRetry={noop}
      onTerminateAndRecycle={noop}
    />
  )
})

export const busyClosing = defineFixture({
  width: 640,
  render: () => (
    <WorktreeRecycleOccupancyDialog
      open
      promptKey="local::repo-1::PCXPV3::inst-1"
      workspaceLabel="PCXPV3"
      occupancy={{
        kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
        path: '/Users/xpy/orca/workspaces/mida2025/PCXPV3',
        processes: [
          { pid: 51656, name: 'dotnet' },
          { pid: 84580, name: 'node' }
        ],
        canTerminate: false
      }}
      busyAction="terminate"
      error=""
      onCancel={noop}
      onRetry={noop}
      onTerminateAndRecycle={noop}
    />
  )
})

export const unidentified = defineFixture({
  width: 640,
  render: () => (
    <WorktreeRecycleOccupancyDialog
      open
      promptKey="local::repo-1::PCXPV3::inst-win"
      workspaceLabel="PCXPV3"
      occupancy={{
        kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
        path: 'C:\\Users\\xpy\\orca\\workspaces\\mida2025\\PCXPV3',
        processes: [],
        canTerminate: false
      }}
      busyAction={null}
      error=""
      onCancel={noop}
      onRetry={noop}
      onTerminateAndRecycle={noop}
    />
  )
})

export const terminationError = defineFixture({
  width: 640,
  render: () => (
    <WorktreeRecycleOccupancyDialog
      open
      promptKey="local::repo-1::PCXPV3::inst-err"
      workspaceLabel="PCXPV3"
      occupancy={{
        kind: WORKTREE_RECYCLE_HOST_OCCUPANCY_KIND,
        path: '/Users/xpy/orca/workspaces/mida2025/PCXPV3',
        processes: [{ pid: 51656, name: 'dotnet' }],
        canTerminate: false
      }}
      busyAction={null}
      error="Could not close dotnet (PID 51656): EPERM: operation not permitted. Close it manually and retry."
      onCancel={noop}
      onRetry={noop}
      onTerminateAndRecycle={noop}
    />
  )
})
