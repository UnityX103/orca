import { CodexTurnOrdinals } from './codex-turn-ordinals'
import { CodexOpenTextItems } from './codex-open-text-items'
import { writeMcpAppRow } from '../../../native-chat/mcp-apps/mcp-app-row-write'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { codexJournalItem } from '../items/codex-structured-item-translation'
import {
  codexItemIdentity,
  readCodexThreadItem,
  type CodexThreadItem,
  codexTurnItemKey
} from '../items/codex-thread-item-identity'
import { createCodexStructuredItemStreams } from '../items/codex-structured-item-streams'
import { readCodexItemStreamRecord } from '../items/codex-structured-item-stream-events'
import type { CodexHelperName } from '../items/codex-collab-agent-item-translation'
import {
  boundStreamItem,
  codexStructuredItemKey
} from '../items/codex-structured-item-stream-bounds'
import { codexCommandOutlivesTurn } from '../items/codex-command-lifecycle'
import {
  type CodexActiveJournalItem,
  type CodexItemTranslation,
  type CodexJournalItemNotification,
  type CodexJournalTranslationAdmission,
  type CodexJournalTranslatorDeps,
  CODEX_JOURNAL_ADMITTED
} from './codex-structured-journal-contracts'
import {
  MAX_CODEX_DETAIL_BYTES,
  MAX_CODEX_DETAIL_ENTRIES,
  MAX_CODEX_IDENTITY_ENTRIES
} from './codex-structured-journal-limits'
import { appendCodexTranslatedItem } from './codex-structured-journal-sink'
import { readCodexJournalString } from './codex-structured-journal-translation-values'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { readCodexDispatchEcho } from '../turns/codex-dispatch-receipt-correlation'
import { codexCompletedItem } from '../items/codex-unfinished-item-body'
import { trimCodexActiveItems } from './codex-active-item-eviction'
import {
  endedJournalReasoning,
  withJournalReasoningLifecycle,
  type JournalReasoningLifecycle
} from '../../../native-chat/agent-session-journal/item-lifecycle/journal-reasoning-row'
import type { CodexRowAttribution } from '../background-work/codex-subagent-linkage'
import { codexFileChangeApprovalDetail } from '../prompts/codex-file-change-approval-detail'
import { CodexJournalCitations } from './codex-journal-citations'

export class CodexJournalItems {
  readonly ordinals = new CodexTurnOrdinals()
  readonly activeItems = new Map<string, CodexActiveJournalItem>()
  readonly streams
  readonly citations: CodexJournalCitations
  readonly openText: CodexOpenTextItems
  /** Each item's row: live by `codexStructuredItemKey`; imported or seeded by `codexTurnItemKey`. */
  readonly identities = new Map<string, AgentJournalItemIdentity>()
  private readonly details = new Map<string, string>()

  constructor(
    private readonly deps: Pick<
      CodexJournalTranslatorDeps,
      | 'sink'
      | 'coalesceMs'
      | 'maxRetainedBytes'
      | 'schedule'
      | 'now'
      | 'historyImport'
      | 'dispatchEchoes'
      | 'mcpApps'
    > & { attributionFor: CodexRowAttribution },
    private readonly activeTurn: (threadId: string) => string | null,
    private readonly suppress: (threadId: string, turnId: string) => void,
    private readonly helperName?: CodexHelperName
  ) {
    this.citations = new CodexJournalCitations(deps.sink)
    this.streams = createCodexStructuredItemStreams({
      sink: deps.sink,
      coalesceMs: deps.coalesceMs,
      maxRetainedBytes: deps.maxRetainedBytes,
      schedule: deps.schedule,
      turnIdFor: (threadId, params) => readCodexTurnId(params) ?? this.activeTurn(threadId),
      identityFor: (threadId, turnId, item) => {
        const identity = this.identityFor(threadId, turnId, item)
        this.openText.note(threadId, turnId, item, identity, false)
        return identity
      },
      attributionFor: deps.attributionFor,
      onPersisted: (threadId, itemId) => this.openText.markPersisted(threadId, itemId)
    })
    this.openText = new CodexOpenTextItems(this, deps.sink, activeTurn, deps.historyImport)
  }

  detailFor(threadId: string, itemId: string): string | null {
    const key = codexStructuredItemKey(threadId, itemId)
    const item = this.activeItems.get(key)?.item
    return item?.type === 'fileChange'
      ? codexFileChangeApprovalDetail(item.changes)
      : (this.details.get(key) ?? null)
  }

  handle(
    event: CodexJournalItemNotification,
    source: 'live' | 'history' = 'live'
  ): CodexItemTranslation {
    const params = readCodexItemStreamRecord(event.params)
    const rawItem = readCodexThreadItem(params.item)
    if (!rawItem) {
      return { handled: false }
    }
    const turnId = readCodexTurnId(event.params) ?? this.activeTurn(event.threadId)
    const citation =
      event.method === 'item/completed'
        ? this.citations.complete(rawItem, event.threadId, turnId)
        : null
    const item = citation?.item ?? rawItem
    // A running tool keeps the row it streams to (a seeded one's own, even once out of the cache).
    const tracked = this.activeItems.get(codexStructuredItemKey(event.threadId, item.id))?.identity
    const identity =
      tracked?.provider === 'orca' ? tracked : this.identityFor(event.threadId, turnId, item)
    // Count echoes for stable resume ordinals, but user bubbles come from submissions.
    if (source === 'live' && item.type === 'userMessage') {
      const echo = readCodexDispatchEcho(item, identity, this.deps.dispatchEchoes, event)
      return {
        handled: true,
        admission: CODEX_JOURNAL_ADMITTED,
        ...(echo ? { dispatchEcho: echo } : {})
      }
    }
    if (item.type === 'contextCompaction' && event.method === 'item/started') {
      return { handled: true, admission: CODEX_JOURNAL_ADMITTED }
    }
    const itemKey = codexStructuredItemKey(event.threadId, item.id)
    const active = event.method === 'item/completed' ? this.activeItems.get(itemKey) : undefined
    const receivedAt = event.observedAt ?? this.deps.now?.() ?? Date.now()
    const lifecycle: JournalReasoningLifecycle =
      source === 'history'
        ? endedJournalReasoning()
        : event.method === 'item/completed'
          ? // Without a recorded start, completion cannot establish a duration.
            endedJournalReasoning(active?.startedAt === undefined ? undefined : receivedAt)
          : { state: 'running' }
    const translated = withItemLifecycle(
      codexCompletedItem(
        codexJournalItem(item, this.helperName, active?.item),
        active,
        this.streams
      ),
      lifecycle
    )
    const command = readCodexJournalString(item, 'command')
    if (command) {
      this.details.set(
        itemKey,
        Buffer.from(command, 'utf8').subarray(0, MAX_CODEX_DETAIL_BYTES).toString('utf8')
      )
    }
    if (!translated.body) {
      if (event.method === 'item/completed') {
        this.streams.forget(event.threadId, item.id)
        this.activeItems.delete(itemKey)
        this.openText.delete(event.threadId, item.id)
      } else {
        const admission = this.trimActiveState(this.growsActiveSet(itemKey, item))
        if (!admission.accepted) {
          return { handled: true, admission }
        }
        // Preserve the start time while the row waits for its first text.
        this.track(event.threadId, turnId, item, identity, receivedAt)
      }
      return { handled: true, admission: CODEX_JOURNAL_ADMITTED }
    }
    // Coalescing can delay the first write until completion; preserve the item's start time.
    const startedAt = event.method === 'item/completed' ? active?.startedAt : receivedAt
    const attribution = {
      ...this.deps.attributionFor(event.threadId, turnId),
      ...(startedAt === undefined ? {} : { observedAt: startedAt })
    }
    const admission = appendCodexTranslatedItem(
      this.deps.sink,
      event.method,
      identity,
      translated,
      attribution
    )
    if (!admission.accepted) {
      return { handled: true, admission }
    }
    const body = translated.body
    // Live non-message rows are keyed by item id alone: each write claims the row from an earlier
    // turn's call whose app is still being captured.
    if (source === 'live' && identity.provider === 'orca') {
      this.deps.mcpApps?.observe(event.threadId, turnId, item, (mcpApp) => {
        if (body?.kind === 'tool-call') {
          writeMcpAppRow(
            this.deps.sink,
            identity,
            { ...body, mcpApp },
            this.deps.attributionFor(event.threadId, turnId)
          )
        }
      })
    }
    if (event.method === 'item/completed') {
      citation?.commit(identity, attribution)
      this.streams.forget(event.threadId, item.id)
      this.activeItems.delete(itemKey)
      this.openText.delete(event.threadId, item.id)
    } else {
      const trimAdmission = this.trimActiveState(this.growsActiveSet(itemKey, item))
      if (!trimAdmission.accepted) {
        return { handled: true, admission: trimAdmission }
      }
      this.track(event.threadId, turnId, item, identity, receivedAt, true)
    }
    return { handled: true, admission: CODEX_JOURNAL_ADMITTED }
  }

  dispose(): void {
    this.streams.dispose()
    this.openText.clear()
    this.identities.clear()
    this.details.clear()
    this.activeItems.clear()
  }

  /** A kept agent's running command: later output streams onto its row with its saved fields. */
  seedRunning(thread: string, turn: string, item: CodexThreadItem, id?: AgentJournalItemIdentity) {
    return this.track(thread, turn, item, id ?? this.identityFor(thread, turn, item))
  }

  private track(
    threadId: string,
    turnId: string | null,
    item: CodexThreadItem,
    identity: AgentJournalItemIdentity,
    startedAt?: number,
    persisted = false
  ): AgentJournalItemIdentity {
    const retainedItem = codexCommandOutlivesTurn(item)
      ? (boundStreamItem(item) as CodexThreadItem)
      : item
    this.streams.track(threadId, turnId, retainedItem, identity, startedAt)
    this.openText.note(threadId, turnId, retainedItem, identity, persisted)
    this.activeItems.set(codexStructuredItemKey(threadId, item.id), {
      threadId,
      turnId,
      identity,
      item: retainedItem,
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(this.helperName ? { helperName: this.helperName } : {})
    })
    return identity
  }

  private identityFor(
    threadId: string,
    turnId: string | null,
    item: Parameters<typeof codexItemIdentity>[0]['item']
  ): AgentJournalItemIdentity {
    const turnKey = codexTurnItemKey(threadId, turnId, item.id)
    const key = this.deps.historyImport ? turnKey : codexStructuredItemKey(threadId, item.id)
    // A row history import left running is seeded under its turn; its live end updates it.
    const existing = this.identities.get(turnKey) ?? this.identities.get(key)
    // Providers can reuse a message id in a later turn; that message is a new row.
    if (existing && !(turnId && existing.provider === 'codex' && existing.turnId !== turnId)) {
      return existing
    }
    const identity = codexItemIdentity({
      threadId,
      turnId,
      item,
      ordinals: this.ordinals,
      historyImport: this.deps.historyImport
    })
    this.identities.set(key, identity)
    while (this.identities.size > MAX_CODEX_IDENTITY_ENTRIES) {
      this.identities.delete(this.identities.keys().next().value ?? '')
    }
    while (this.details.size > MAX_CODEX_DETAIL_ENTRIES) {
      const oldest = this.details.keys().next().value
      if (typeof oldest === 'string') {
        this.details.delete(oldest)
      }
    }
    return identity
  }

  private growsActiveSet(itemKey: string, item: CodexThreadItem): boolean {
    return !this.activeItems.has(itemKey) && !codexCommandOutlivesTurn(item)
  }

  private trimActiveState(incoming: boolean): CodexJournalTranslationAdmission {
    return trimCodexActiveItems({
      incoming,
      activeItems: this.activeItems,
      streams: this.streams,
      sink: this.deps.sink,
      attributionFor: this.deps.attributionFor,
      onEvicted: (evicted) => {
        this.streams.forget(evicted.threadId, evicted.item.id)
        this.openText.delete(evicted.threadId, evicted.item.id)
        this.suppress(evicted.threadId, evicted.turnId ?? 'outside-turn')
      }
    })
  }
}

function withItemLifecycle(
  item: ReturnType<typeof codexJournalItem>,
  state: JournalReasoningLifecycle
): ReturnType<typeof codexJournalItem> {
  return item.body ? { ...item, body: withJournalReasoningLifecycle(item.body, state) } : item
}
