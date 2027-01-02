import { ipcMain } from 'electron'
import type * as NativeChatIpc from './native-chat'
import { registerLazyIpcHandleGroup } from './lazy-ipc-handle-group'
import { abortWhenRendererGone } from './renderer-requests/renderer-lifetime-abort'
import { closeFinishedBotChatIfIdle } from '../bots/bot-finished-chat-close'
import {
  clearStructuredSessionUnsentDraftsForSender,
  setStructuredSessionUnsentDraft
} from '../bots/bot-item-tab'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

const NATIVE_CHAT_HANDLE_CHANNELS = [
  'nativeChat:readSession',
  'nativeChat:resolveGrokTranscriptPath',
  'nativeChat:conversationNameFailureOutput'
] as const

export function registerLazyNativeChatHandlers(runtime?: OrcaRuntimeService): void {
  let loadedModule: Promise<typeof NativeChatIpc> | null = null
  const draftPresenceSenders = new Map<number, () => void>()
  const loadModule = (): Promise<typeof NativeChatIpc> => {
    if (!loadedModule) {
      loadedModule = import('./native-chat').catch((error: unknown) => {
        loadedModule = null
        throw error
      })
    }
    return loadedModule
  }

  registerLazyIpcHandleGroup(NATIVE_CHAT_HANDLE_CHANNELS, async (ipc) => {
    const mod = await loadModule()
    mod.registerNativeChatHandleChannels(ipc)
  })

  ipcMain.on('nativeChat:subscribe', (event, args: NativeChatIpc.NativeChatSubscribeArgs) => {
    void loadModule()
      .then((mod) => {
        mod.handleNativeChatSubscribeEvent(event, args)
      })
      .catch(() => undefined)
  })

  ipcMain.on('nativeChat:unsubscribe', (event, args: { subscriptionId: string }) => {
    if (!loadedModule) {
      return
    }
    const senderId = event.sender.id
    void loadedModule
      .then((mod) => {
        mod.teardownSubscription(senderId, args.subscriptionId)
      })
      .catch(() => undefined)
  })

  const recycleIfFinished = (sessionId: string): void => {
    if (!runtime) {
      return
    }
    void closeFinishedBotChatIfIdle(runtime, sessionId).catch((error: unknown) =>
      console.warn('[bots] could not recycle finished item tab after draft cleared', error)
    )
  }

  ipcMain.on('nativeChat:setDraftPresence', (event, args: unknown) => {
    if (
      !args ||
      typeof args !== 'object' ||
      !('sessionId' in args) ||
      !('hasDraft' in args) ||
      typeof args.sessionId !== 'string' ||
      typeof args.hasDraft !== 'boolean'
    ) {
      return
    }
    const sender = event.sender
    if (sender.isDestroyed()) {
      return
    }
    const senderId = sender.id
    if (args.hasDraft && !draftPresenceSenders.has(senderId)) {
      const lifetime = abortWhenRendererGone(sender)
      const onGone = (): void => {
        draftPresenceSenders.delete(senderId)
        lifetime.dispose()
        for (const clearedSessionId of clearStructuredSessionUnsentDraftsForSender(senderId)) {
          recycleIfFinished(clearedSessionId)
        }
      }
      lifetime.signal.addEventListener('abort', onGone, { once: true })
      draftPresenceSenders.set(senderId, () => {
        lifetime.signal.removeEventListener('abort', onGone)
        lifetime.dispose()
      })
    }
    if (setStructuredSessionUnsentDraft(senderId, args.sessionId, args.hasDraft)) {
      recycleIfFinished(args.sessionId)
    }
  })
}
