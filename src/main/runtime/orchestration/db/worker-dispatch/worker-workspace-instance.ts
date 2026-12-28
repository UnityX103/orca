import { readWorkerTerminalHostScope } from '../../../../../shared/orchestration/workers/worker-terminal-host-scope'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../orchestration-db'

export function workerWorkspaceIsCurrent(
  runtime: Partial<Pick<OrcaRuntimeService, 'assertWorkspaceLocatorInstance'>>,
  db: OrchestrationDb,
  dispatchId: string
): boolean {
  const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
  const id = resource?.worktree_id ?? db.workerDispatches.getWorkerDispatch(dispatchId)?.worktree_id
  if (!id) {
    return true
  }
  const host = readWorkerTerminalHostScope(resource?.host_scope)
  if (host.kind === 'remote') {
    return true
  }
  try {
    runtime.assertWorkspaceLocatorInstance?.(
      id,
      resource?.workspace_instance_id ?? undefined,
      'local'
    )
    return true
  } catch {
    return false
  }
}
