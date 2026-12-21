import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../shared/agent-session/identity/orca-session-address-prefix'
import {
  chatSessionForTabId,
  copiedTerminalTabId,
  findTerminalsForTabId,
  type SessionTabsInventory
} from './copied-tab-reference-parse'

export {
  chatSessionForTabId,
  copiedTabValue,
  findTerminalsForTabId,
  normalizeAgentReference,
  normalizeBrowserPageReference,
  type SessionTabsInventory
} from './copied-tab-reference-parse'

/** Maps a copied chat or terminal tab id given as a target party; `remote` hosts own their tabs. */
export async function resolveRecipientReference(
  client: RuntimeClient,
  to: string,
  options: { remote?: boolean; flag?: '--terminal' | '--to' } = {}
): Promise<string> {
  const chatSession = chatSessionForTabId(to)
  if (chatSession) {
    return `${ORCA_SESSION_ADDRESS_PREFIX}${chatSession}`
  }
  return options.remote ? to : resolveTerminalReference(client, to, options.flag ?? '--to')
}

/** Only an older host's missing method passes the value through; other failures surface as they are. */
async function callUnlessMissing<T>(client: RuntimeClient, method: string, params: unknown) {
  try {
    return (await client.call<T>(method, params)).result
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      return null
    }
    throw error
  }
}

/** Maps a copied terminal tab id to its terminal handle; handles and other values pass through. */
export async function resolveTerminalReference(
  client: RuntimeClient,
  terminal: string,
  /** The flag the caller read the value from, so recovery steps name the flag to retry with. */
  flag: '--terminal' | '--to' = '--terminal'
): Promise<string> {
  const tabId = copiedTerminalTabId(terminal)
  if (!tabId) {
    return terminal
  }
  const inventory = await callUnlessMissing<SessionTabsInventory>(
    client,
    'session.tabs.listAll',
    null
  )
  const panes =
    inventory && Array.isArray(inventory.snapshots) ? findTerminalsForTabId(inventory, tabId) : []
  if (panes.length === 0) {
    return terminal
  }
  const handles = panes.flatMap((pane) => (pane.handle ? [pane.handle] : []))
  if (panes.length === 1 && handles.length === 1) {
    return handles[0]
  }
  if (handles.length === 0) {
    throw new RuntimeClientError(
      'terminal_not_ready',
      `Tab ${tabId} has no running terminal yet.`,
      { nextSteps: ['Open the tab in Orca, then retry.'] }
    )
  }
  // A split tab holds several terminals; picking one would act on a pane the user did not mean.
  throw new RuntimeClientError(
    'invalid_argument',
    `Tab ${tabId} holds ${panes.length} terminals. Pass one of their handles as ${flag}.`,
    { nextSteps: handles.map((handle) => `${flag} ${handle}`) }
  )
}
