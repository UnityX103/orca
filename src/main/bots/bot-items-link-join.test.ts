import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { BotItemLinkJoin } from './items/bot-items-link-join'
import type { BotWorkRuntime } from './work/bot-work-runtime'
import { BotItemShowReadSchema } from '../../shared/bots/items/bot-item-schema'
import { makeTestBotItem } from '../../shared/bots/items/bot-item.test-fixture'
import type { BotItemLinkView } from '../../shared/bots/items/bot-items'

let db: OrchestrationDb
beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})
afterEach(() => {
  vi.restoreAllMocks()
  db.close()
})

function newJoin(): BotItemLinkJoin {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a worker with no terminal reads the DB and an empty status snapshot only.
  const runtime = {
    getOrchestrationDb: () => db,
    getOrchestrationFleetAgentStatusSnapshot: () => []
  } as unknown as BotWorkRuntime
  const join = new BotItemLinkJoin(runtime, () => ({ pr: {}, issue: {} }))
  return join
}

async function itemLink(
  dispatchId: string,
  join = newJoin()
): Promise<Extract<BotItemLinkView, { kind: 'dispatch' }>> {
  const reads = await join.readLinkedWorkers([dispatchId])
  const view = join.linkView(
    { itemUid: 'item', kind: 'dispatch', ref: dispatchId, addedEvent: 1 },
    reads.get(dispatchId)
  )
  if (view.kind !== 'dispatch') {
    throw new Error('expected a dispatch link')
  }
  return view
}

describe('item worker links', () => {
  it('resolves server-owned remote follow-ups without local tasks rows, advances lineage, and inherits titles', async () => {
    const task = db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: 'Face search realtime updates',
      taskTitle: 'Face search realtime updates'
    })
    db.db
      .prepare(
        `INSERT INTO remote_run_links (conversation_id, run_id, environment_id, peer_fingerprint, home_fingerprint, server_name, state)
         VALUES ('conv_win', 'run_legacy_local', 'env_win', 'fp_win', 'fp_home', 'Windows Box', 'open')`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO remote_dispatches (
           dispatch_id, conversation_id, run_id, environment_id, task_id, status, worker_state,
           agent, worktree_id, created_at, updated_at
         ) VALUES (
           'ctx_win_1', 'conv_win', 'run_legacy_local', 'env_win', ?, 'completed', 'succeeded',
           'antigravity', 'repo::C:/workspaces/face-search', '2026-12-27 03:50:00', '2026-12-27 05:11:00'
         )`
      )
      .run(task.id)
    // Follow-up whose task_id lives only on the paired server (no local tasks row) and links via follow_up_of_dispatch_id.
    db.db
      .prepare(
        `INSERT INTO remote_dispatches (
           dispatch_id, conversation_id, run_id, environment_id, task_id, status, worker_state,
           agent, worktree_id, follow_up_of_dispatch_id, progress_note, progress_updated_at,
           created_at, updated_at
         ) VALUES (
           'ctx_win_2', 'conv_win', 'run_legacy_local', 'env_win', 'task_remote_only_2', 'dispatched', 'ready',
           'antigravity', 'repo::C:/workspaces/face-search', 'ctx_win_1', 'Recording MP4', '2026-12-27 06:30:00',
           '2026-12-27 06:26:00', '2026-12-27 06:26:10'
         )`
      )
      .run()
    // Pre-migration follow-up without follow_up_of_dispatch_id or local tasks row, sharing conversation + worktree.
    db.db
      .prepare(
        `INSERT INTO remote_dispatches (
           dispatch_id, conversation_id, run_id, environment_id, task_id, status, worker_state,
           agent, worktree_id, created_at, updated_at
         ) VALUES (
           'ctx_win_legacy_followup', 'conv_win', 'run_legacy_local', 'env_win', 'task_remote_only_legacy', 'dispatched', 'ready',
           'antigravity', 'repo::C:/workspaces/face-search', '2026-12-27 06:27:00', '2026-12-27 06:27:10'
         )`
      )
      .run()

    const join = newJoin()
    const fromInitial = await itemLink('ctx_win_1', join)
    expect(fromInitial).toMatchObject({
      ref: 'ctx_win_1',
      latest: 'ctx_win_2',
      state: 'working',
      title: 'Face search realtime updates',
      host: 'Windows Box',
      hostEnvironmentId: 'env_win',
      agent: 'antigravity',
      progressNote: 'Recording MP4'
    })

    const fromFollowUp = await itemLink('ctx_win_2', join)
    expect(fromFollowUp).toMatchObject({
      ref: 'ctx_win_2',
      latest: null,
      state: 'working',
      title: 'Face search realtime updates',
      host: 'Windows Box',
      hostEnvironmentId: 'env_win'
    })

    const fromLegacyFollowUp = await itemLink('ctx_win_legacy_followup', join)
    expect(fromLegacyFollowUp).toMatchObject({
      ref: 'ctx_win_legacy_followup',
      state: 'working',
      title: 'Face search realtime updates',
      host: 'Windows Box',
      hostEnvironmentId: 'env_win'
    })

    const parsed = BotItemShowReadSchema.parse({
      item: makeTestBotItem(145, { links: [fromInitial, fromFollowUp] }),
      events: []
    })
    expect(parsed.item.links[0]).toMatchObject({
      kind: 'dispatch',
      state: 'working',
      hostEnvironmentId: 'env_win',
      progressNote: 'Recording MP4'
    })
  })
})
