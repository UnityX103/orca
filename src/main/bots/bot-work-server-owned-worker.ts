// A worker a paired server runs as its own (worker-start --on): known here only by this Orca's
// record of it, as worker-show reads it, never by a call there.
import { buildOrchestrationTaskDisplayMetadata } from '../../shared/orchestration/orchestration-task-display'
import type { OrchestrationSessionWorkerState } from '../../shared/orchestration-session-workers'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  isRemoteDispatchTerminal,
  type RemoteDispatchRow
} from '../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import { exposeUtcTimestamp } from '../runtime/orchestration/db/utc-timestamp'
import { remoteServerName } from '../runtime/orchestration/federation/remote-owned/remote-owned-reads'
import type { BotWorkWorker } from './bot-work-types'

type ServerOwnedRuntime = Pick<
  OrcaRuntimeService,
  'getOrchestrationDb' | 'resolveOrchestrationWorkerServer'
>

type ServerOwnedWorkerRow = Pick<
  RemoteDispatchRow,
  | 'dispatch_id'
  | 'environment_id'
  | 'task_id'
  | 'status'
  | 'worker_state'
  | 'agent'
  | 'task_settled_here'
  | 'progress_note'
  | 'progress_updated_at'
  | 'created_at'
  | 'updated_at'
  | 'worktree_id'
> & {
  origin_id: string
  spec: string | null
  task_title: string | null
  display_name: string | null
  link_state: string | null
  server_name: string | null
}

// One state-only batch query: LEFT JOIN tasks so remote follow-ups whose Task lives only on the
// paired server are never dropped, walk follow_up_of_dispatch_id forward to the newest Dispatch in
// the chain, and inherit a missing title from the chain (or an earlier row in the same workspace).
const SERVER_OWNED_WORKERS_SQL = `WITH RECURSIVE
  requested(origin_id) AS (
    SELECT value FROM json_each(?)
  ),
  forward(origin_id, dispatch_id, conversation_id, depth, visited) AS (
    SELECT req.origin_id, r.dispatch_id, r.conversation_id, 0, ',' || r.dispatch_id || ','
    FROM requested req
    JOIN remote_dispatches r ON r.dispatch_id = req.origin_id
    UNION ALL
    SELECT f.origin_id, child.dispatch_id, child.conversation_id, f.depth + 1,
      f.visited || child.dispatch_id || ','
    FROM forward f
    JOIN remote_dispatches child
      ON child.follow_up_of_dispatch_id = f.dispatch_id
      AND child.conversation_id = f.conversation_id
    WHERE f.depth < 64
      AND instr(f.visited, ',' || child.dispatch_id || ',') = 0
  ),
  latest_for_origin AS (
    SELECT origin_id, dispatch_id
    FROM (
      SELECT f.origin_id, f.dispatch_id,
        ROW_NUMBER() OVER (PARTITION BY f.origin_id ORDER BY f.depth DESC, rd.rowid DESC) AS rn
      FROM forward f
      JOIN remote_dispatches rd ON rd.dispatch_id = f.dispatch_id
    )
    WHERE rn = 1
  ),
  ancestors(origin_id, dispatch_id, conversation_id, follow_up_of_dispatch_id, depth, visited) AS (
    SELECT l.origin_id, r.dispatch_id, r.conversation_id, r.follow_up_of_dispatch_id, 0,
      ',' || r.dispatch_id || ','
    FROM latest_for_origin l
    JOIN remote_dispatches r ON r.dispatch_id = l.dispatch_id
    UNION ALL
    SELECT a.origin_id, p.dispatch_id, p.conversation_id, p.follow_up_of_dispatch_id, a.depth + 1,
      a.visited || p.dispatch_id || ','
    FROM ancestors a
    JOIN remote_dispatches p
      ON p.dispatch_id = a.follow_up_of_dispatch_id
      AND p.conversation_id = a.conversation_id
    WHERE a.depth < 64
      AND a.follow_up_of_dispatch_id IS NOT NULL
      AND instr(a.visited, ',' || p.dispatch_id || ',') = 0
  ),
  inherited_title AS (
    SELECT origin_id, spec, task_title, display_name
    FROM (
      SELECT a.origin_id, t.spec, COALESCE(t.task_title, p.task_title) AS task_title, t.display_name,
        ROW_NUMBER() OVER (PARTITION BY a.origin_id ORDER BY a.depth ASC) AS rn
      FROM ancestors a
      JOIN remote_dispatches p ON p.dispatch_id = a.dispatch_id
      LEFT JOIN tasks t ON t.id = p.task_id
      WHERE COALESCE(t.task_title, t.display_name, p.task_title, t.spec) IS NOT NULL
    )
    WHERE rn = 1
  )
SELECT l.origin_id, r.dispatch_id, r.environment_id, r.task_id, r.status,
  r.worker_state, r.agent, r.task_settled_here, r.progress_note, r.progress_updated_at,
  r.created_at, r.updated_at, r.worktree_id,
  COALESCE(t.spec, it.spec, (
    SELECT t2.spec FROM remote_dispatches r2
    LEFT JOIN tasks t2 ON t2.id = r2.task_id
    WHERE r.worktree_id IS NOT NULL
      AND r2.conversation_id = r.conversation_id
      AND r2.worktree_id = r.worktree_id
      AND r2.rowid <= r.rowid
      AND COALESCE(t2.task_title, t2.display_name, r2.task_title, t2.spec) IS NOT NULL
    ORDER BY r2.rowid DESC LIMIT 1
  )) AS spec,
  COALESCE(t.task_title, r.task_title, it.task_title, (
    SELECT COALESCE(t2.task_title, r2.task_title) FROM remote_dispatches r2
    LEFT JOIN tasks t2 ON t2.id = r2.task_id
    WHERE r.worktree_id IS NOT NULL
      AND r2.conversation_id = r.conversation_id
      AND r2.worktree_id = r.worktree_id
      AND r2.rowid <= r.rowid
      AND COALESCE(t2.task_title, t2.display_name, r2.task_title, t2.spec) IS NOT NULL
    ORDER BY r2.rowid DESC LIMIT 1
  )) AS task_title,
  COALESCE(t.display_name, it.display_name, (
    SELECT t2.display_name FROM remote_dispatches r2
    LEFT JOIN tasks t2 ON t2.id = r2.task_id
    WHERE r.worktree_id IS NOT NULL
      AND r2.conversation_id = r.conversation_id
      AND r2.worktree_id = r.worktree_id
      AND r2.rowid <= r.rowid
      AND COALESCE(t2.task_title, t2.display_name, r2.task_title, t2.spec) IS NOT NULL
    ORDER BY r2.rowid DESC LIMIT 1
  )) AS display_name,
  link.state AS link_state, link.server_name
FROM latest_for_origin l
JOIN remote_dispatches r ON r.dispatch_id = l.dispatch_id
LEFT JOIN tasks t ON t.id = r.task_id
LEFT JOIN inherited_title it ON it.origin_id = l.origin_id
LEFT JOIN remote_run_links link ON link.conversation_id = r.conversation_id`

function workerState(
  record: Pick<RemoteDispatchRow, 'status' | 'worker_state'>,
  reporting: boolean
): OrchestrationSessionWorkerState {
  if (!isRemoteDispatchTerminal(record)) {
    // A re-made pairing stops the server reporting it here, so its last state proves nothing.
    return reporting ? 'working' : 'unverifiable'
  }
  if (record.worker_state === null) {
    return record.status === 'completed' ? 'completed' : 'failed'
  }
  return record.worker_state === 'succeeded'
    ? 'completed'
    : record.worker_state === 'failed'
      ? 'failed'
      : 'stopped'
}

function epochMs(timestamp: string): number | null {
  const parsed = Date.parse(exposeUtcTimestamp(timestamp) ?? timestamp)
  return Number.isFinite(parsed) ? parsed : null
}

function remoteWorktreeName(worktreeId: string | null): string | null {
  if (!worktreeId) {
    return null
  }
  const split = worktreeId.indexOf('::')
  const rawPath = (split !== -1 ? worktreeId.slice(split + 2) : worktreeId).replace(/[\\/]+$/, '')
  const base = rawPath.split(/[\\/]/).at(-1)?.trim() ?? ''
  return base || null
}

function projectServerOwnedWorker(
  record: ServerOwnedWorkerRow,
  hostName: string | null
): BotWorkWorker {
  const state = workerState(record, record.link_state !== 'closed')
  const progress =
    record.status === 'dispatched' &&
    !record.task_settled_here &&
    !isRemoteDispatchTerminal(record) &&
    record.progress_note
      ? { note: record.progress_note, updatedAt: record.progress_updated_at }
      : null
  const display = buildOrchestrationTaskDisplayMetadata({
    spec: record.spec ?? '',
    taskTitle: record.task_title,
    displayName: record.display_name
  })
  return {
    dispatchId: record.dispatch_id,
    taskId: record.task_id,
    title:
      display.taskTitle ||
      display.displayName ||
      remoteWorktreeName(record.worktree_id) ||
      record.task_id,
    agent: record.agent,
    state,
    ...(progress
      ? {
          progressNote: progress.note,
          progressUpdatedAt: progress.updatedAt ? epochMs(progress.updatedAt) : null
        }
      : {}),
    stopped: record.worker_state === 'stopped' || record.worker_state === 'abandoned',
    // Its Dispatch failed there before any worker ran.
    startFailed: record.worker_state === null && record.status === 'failed',
    host: record.environment_id,
    hostName,
    // The workspace is the server's; this Orca's record doesn't name it.
    worktreeId: null,
    startedAt: epochMs(record.created_at) ?? Date.now(),
    settledAt: state === 'working' || state === 'unverifiable' ? null : epochMs(record.updated_at)
  }
}

/** Batch-reads server-owned workers in one state-only query without selecting task or report payloads. */
export async function readServerOwnedWorkers(
  runtime: ServerOwnedRuntime,
  dispatchIds: readonly string[]
): Promise<Map<string, BotWorkWorker | null>> {
  const unique = [...new Set(dispatchIds)]
  const out = new Map<string, BotWorkWorker | null>()
  if (unique.length === 0) {
    return out
  }
  const db = runtime.getOrchestrationDb()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SERVER_OWNED_WORKERS_SQL selects exact ServerOwnedWorkerRow columns.
  const rows = db.db
    .prepare(SERVER_OWNED_WORKERS_SQL)
    .all(JSON.stringify(unique)) as ServerOwnedWorkerRow[]
  const byId = new Map(rows.map((row) => [row.origin_id, row]))
  const hostNames = new Map<string, Promise<string | null>>()
  for (const id of unique) {
    const row = byId.get(id)
    if (!row) {
      out.set(id, null)
      continue
    }
    const key = `${row.environment_id}\0${row.server_name ?? ''}`
    let hostName = hostNames.get(key)
    if (!hostName) {
      hostName = remoteServerName(runtime, row.environment_id, row.server_name)
      hostNames.set(key, hostName)
    }
    out.set(id, projectServerOwnedWorker(row, await hostName))
  }
  return out
}

/** The worker a server runs for this Orca's Dispatch, or null when no server runs it. */
export async function readServerOwnedWorker(
  runtime: ServerOwnedRuntime,
  dispatchId: string
): Promise<BotWorkWorker | null> {
  return (await readServerOwnedWorkers(runtime, [dispatchId])).get(dispatchId) ?? null
}
