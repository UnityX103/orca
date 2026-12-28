// Records a Dispatch named in a paired server's RPC answer so follow-ups route there and keep lineage.
import type { OrchestrationDb } from '../../db/orchestration-db'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import { getRemoteDispatch } from '../../db/remote-owned/remote-dispatch-records'
import { adoptRemoteAttempt } from '../../db/remote-owned/remote-placements'
import { getOpenRemoteRunLink, type RemoteRunLinkRow } from '../../db/remote-owned/remote-run-links'
import { answeredWorktreeId, stringField } from './remote-owned-answers'

export function seedNamedRemoteDispatches(
  db: OrchestrationDb,
  subject: { link: RemoteRunLinkRow; dispatchId?: string },
  method: string,
  answer: unknown
): void {
  const named: Record<string, unknown> = answer && typeof answer === 'object' ? { ...answer } : {}
  const dispatchId = stringField(named, 'dispatchId')
  const taskId = stringField(named, 'taskId')
  if (!dispatchId || !taskId) {
    return
  }
  const followUpOf =
    (method === 'orchestration.send' || method === 'orchestration.reply') &&
    subject.dispatchId &&
    dispatchId !== subject.dispatchId
      ? subject.dispatchId
      : null
  const seen = {
    taskId,
    dispatchId,
    worktreeId: answeredWorktreeId(answer),
    earlierDispatchId: subject.dispatchId,
    followUpOf
  }
  const created = runLifecycleWriteTransaction(db.db, 'seed_remote_dispatch', () => {
    const open = getOpenRemoteRunLink(db, subject.link.conversation_id)
    const isNew = open !== undefined && !getRemoteDispatch(db, dispatchId)
    if (open) {
      adoptRemoteAttempt(db, open, seen)
    }
    return isNew
  })
  if (created) {
    db.crewChanges.notify()
  }
}
