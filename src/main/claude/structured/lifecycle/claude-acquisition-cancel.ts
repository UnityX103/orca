import { cancelProcessAcquisition } from '@orca/process-host/cancel-process-acquisition'
import type { ClaudeAcquisitionAttempt } from '../claude-structured-session-state'

export async function cancelClaudeAcquisitionAttempt(
  attempt: ClaudeAcquisitionAttempt | undefined
): Promise<boolean> {
  if (!attempt) {
    return true
  }
  return cancelProcessAcquisition({
    cancel: () => {
      attempt.cancelled = true
      attempt.delivery.dispose()
    },
    connection: () => attempt.connection,
    exitProven: () => attempt.exitProven,
    finished: attempt.finished
  })
}
