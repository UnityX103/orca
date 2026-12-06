import {
  BOBOT_STRUCTURED_AGENT,
  bobotStructuredLaunchPart
} from '../../../bobot/bobot-structured-runtime'
import { agentSessionAttachmentStoreRoot } from '../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import {
  composeStructuredLaunch,
  structuredAgentLaunchSources
} from '../launch/structured-agent-launch-composition'
import { BOBOT_CHAT_PROGRAM } from './structured-agent-runtime-metadata'
import { createStructuredClaudeRuntimeAdapter } from './structured-claude-runtime-adapter'
import type {
  StructuredAgentAdapterContext,
  StructuredAgentRuntimeAdapter
} from './structured-agent-runtime-registration-types'

export function createBoBotAdapter(
  context: StructuredAgentAdapterContext
): StructuredAgentRuntimeAdapter {
  const { deps, store, followUps, host } = context
  return createStructuredClaudeRuntimeAdapter({
    store,
    definition: BOBOT_STRUCTURED_AGENT,
    resolveWorkspacePath: deps.resolveWorkspacePath,
    resolveLaunch: composeStructuredLaunch(
      BOBOT_STRUCTURED_AGENT,
      structuredAgentLaunchSources(context),
      bobotStructuredLaunchPart({
        resolveProgram: BOBOT_CHAT_PROGRAM.resolve,
        resolveLaunchArgs: () => deps.resolveLaunchArgs('bobot'),
        attachmentDirectory: agentSessionAttachmentStoreRoot(deps.stateDirectory)
      })
    ),
    onLifecycleEvent: context.deliverLifecycle,
    onChildWorkEvidence: (sessionId, evidence, producer) =>
      host()?.publishChildWorkEvidence(sessionId, evidence, producer),
    onDispatchSettledLate: followUps.onDispatchSettledLate,
    logger: deps.logger,
    ...(deps.readProcessStartTime ? { readProcessStartTime: deps.readProcessStartTime } : {})
  })
}
