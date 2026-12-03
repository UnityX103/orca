import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import type { ClaudeContextFacts } from '../../context-usage/claude-context-facts'
import type { ClaudeStructuredSessionEvent } from '../lifecycle/claude-structured-session-event'
import { journalClaudeFullAccessRefusal } from '../permissions/claude-full-access-refusal-notice'
import type { ClaudeOpenTurn } from '../turns/claude-open-turn'
import { isRootClaudeFrame, observeClaudeRootTurnFrame } from '../turns/claude-turn-opening'
import type { ClaudeJournalTranslatorDeps } from './claude-journal-translator-contract'

type ClaudeRootCycleObservationDeps = {
  context: Pick<ClaudeContextFacts, 'observe'>
  turn: ClaudeOpenTurn
  deps: ClaudeJournalTranslatorDeps
  turnScope: () => AgentJournalTurnScope
}

/** Observe root provider-cycle boundaries, context facts, and full-access refusal fallback. */
export function observeClaudeRootCycleFrame(
  event: Extract<ClaudeStructuredSessionEvent, { type: 'message' }>,
  { context, turn, deps, turnScope }: ClaudeRootCycleObservationDeps
): void {
  context.observe(event.message, event.observedAt ?? Date.now())
  // Root init starts a cycle; replays after root work fold into it, while task frames do not mark cycle work.
  if (!isRootClaudeFrame(event.message)) {
    return
  }
  observeClaudeRootTurnFrame(turn, event)
  // Checked on every root frame: an approved plan settles the fallback without a new init.
  journalClaudeFullAccessRefusal(deps, turnScope)
}
