import { codexCommandOutlivesTurn } from '../items/codex-command-lifecycle'
import { interruptedCodexItemBody } from '../items/codex-unfinished-item-body'
import type { createCodexStructuredItemStreams } from '../items/codex-structured-item-streams'
import type { CodexRowAttribution } from '../background-work/codex-subagent-linkage'
import {
  CODEX_JOURNAL_ADMITTED,
  type CodexActiveJournalItem,
  type CodexJournalTranslationAdmission
} from './codex-structured-journal-contracts'
import { MAX_CODEX_ACTIVE_ITEMS } from './codex-structured-journal-limits'
import { appendCodexLifecycleItem, publishCodexLifecycle } from './codex-structured-journal-sink'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'

/** Evict before tracking so stream bounds cannot discard text needed to settle the evictee. */
export function trimCodexActiveItems(args: {
  incoming: boolean
  activeItems: Map<string, CodexActiveJournalItem>
  streams: ReturnType<typeof createCodexStructuredItemStreams>
  sink: StructuredAgentSessionEventSink
  attributionFor: CodexRowAttribution
  onEvicted: (evicted: CodexActiveJournalItem) => void
}): CodexJournalTranslationAdmission {
  const { incoming, activeItems, streams, sink, attributionFor, onEvicted } = args
  const room = MAX_CODEX_ACTIVE_ITEMS - (incoming ? 1 : 0)
  while (activeItems.size - streams.persistentCount > room) {
    const oldest = [...activeItems].find(
      ([, active]) => !codexCommandOutlivesTurn(active.item)
    )?.[0]
    if (typeof oldest !== 'string') {
      break
    }
    const evicted = activeItems.get(oldest)
    if (evicted) {
      const body = interruptedCodexItemBody(evicted, streams)
      if (body) {
        const admission = appendCodexLifecycleItem(sink, evicted.identity, body, {
          ...attributionFor(evicted.threadId, evicted.turnId),
          ...(evicted.startedAt === undefined ? {} : { observedAt: evicted.startedAt })
        })
        if (!admission.accepted) {
          return admission
        }
        const published = publishCodexLifecycle(sink)
        if (!published.accepted) {
          return published
        }
      }
      onEvicted(evicted)
    }
    activeItems.delete(oldest)
  }
  return CODEX_JOURNAL_ADMITTED
}
