// Server-owned worker rows, read on the orchestration reader thread.
// Kept free of runtime code so the reader worker's graph stays small.
import type { OrchestrationDbConnection } from '../../runtime/orchestration/db/orchestration-db'
import type { RemoteDispatchRow } from '../../runtime/orchestration/db/remote-owned/remote-dispatch-records'

export type ServerOwnedWorkerRow = Pick<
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

export function readServerOwnedWorkerRows(
  connection: OrchestrationDbConnection,
  dispatchIds: readonly string[]
): ServerOwnedWorkerRow[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SERVER_OWNED_WORKERS_SQL selects exact ServerOwnedWorkerRow columns.
  return connection.db
    .prepare(SERVER_OWNED_WORKERS_SQL)
    .all(JSON.stringify(dispatchIds)) as ServerOwnedWorkerRow[]
}
