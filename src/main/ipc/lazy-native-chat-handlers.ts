import type * as NativeChatIpc from './native-chat'
import { BACKEND_NATIVE_CHAT_IPC_INVOKE_CHANNELS } from '#shared/backend/backend-native-chat-ipc-channels'
import type { AgentHookIpcRegistrar } from './agent-hooks/agent-hooks'
import { registerLazyIpcGroup } from './lazy-ipc-group'
import { abortWhenRendererGone } from './renderer-requests/renderer-lifetime-abort'
import { closeFinishedBotChatIfIdle } from '../bots/chats/bot-finished-chat-close'
import {
  clearStructuredSessionUnsentDraftsForSender,
  setStructuredSessionUnsentDraft
} from '../bots/bot-item-tab'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export function registerLazyNativeChatHandlers(
  registrar: AgentHookIpcRegistrar,
  runtime?: OrcaRuntimeService
): () => Promise<void> | void {
  let disposed = false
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

  registerLazyIpcGroup(registrar, BACKEND_NATIVE_CHAT_IPC_INVOKE_CHANNELS, async (ipc) => {
    const mod = await loadModule()
    if (disposed) {
      throw new Error('Native chat IPC handlers disposed while loading')
    }
    mod.registerNativeChatHandleChannels(ipc)
  })

  const onSubscribe = (
    event: Parameters<typeof NativeChatIpc.handleNativeChatSubscribeEvent>[0],
    args: NativeChatIpc.NativeChatSubscribeArgs
  ): void => {
    if (disposed) {
      return
    }
    void loadModule()
      .then((mod) => {
        if (!disposed) {
          mod.handleNativeChatSubscribeEvent(event, args)
        }
      })
      .catch(() => undefined)
  }

  const onUnsubscribe = (
    event: Parameters<typeof NativeChatIpc.handleNativeChatSubscribeEvent>[0],
    args: { subscriptionId?: string }
  ): void => {
    if (!loadedModule || typeof args?.subscriptionId !== 'string') {
      return
    }
    const senderId = event.sender.id
    const subscriptionId = args.subscriptionId
    void loadedModule
      .then((mod) => {
        if (!disposed && !event.sender.isDestroyed()) {
          mod.teardownSubscription(senderId, subscriptionId)
        }
      })
      .catch(() => undefined)
  }

  const recycleIfFinished = (sessionId: string): void => {
    if (!runtime || disposed) {
      return
    }
    void closeFinishedBotChatIfIdle(runtime, sessionId).catch((error: unknown) =>
      console.warn('[bots] could not recycle finished item tab after draft cleared', error)
    )
  }

  const onSetDraftPresence = (
    event: Parameters<typeof NativeChatIpc.handleNativeChatSubscribeEvent>[0],
    args: unknown
  ): void => {
    if (
      disposed ||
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
    if (!sender || (typeof sender.isDestroyed === 'function' && sender.isDestroyed())) {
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
  }

  registrar.on('nativeChat:subscribe', onSubscribe)
  registrar.on('nativeChat:unsubscribe', onUnsubscribe)
  registrar.on('nativeChat:setDraftPresence', onSetDraftPresence)

  return () => {
    if (disposed) {
      return
    }
    disposed = true
    for (const [senderId, disposeSender] of draftPresenceSenders) {
      disposeSender()
      clearStructuredSessionUnsentDraftsForSender(senderId)
    }
    draftPresenceSenders.clear()
    for (const channel of BACKEND_NATIVE_CHAT_IPC_INVOKE_CHANNELS) {
      registrar.removeHandler?.(channel)
    }
    registrar.removeListener?.('nativeChat:subscribe', onSubscribe)
    registrar.removeListener?.('nativeChat:unsubscribe', onUnsubscribe)
    registrar.removeListener?.('nativeChat:setDraftPresence', onSetDraftPresence)
    if (!loadedModule) {
      return
    }
    return loadedModule.then((mod) => mod.teardownAllSubscriptions()).catch(() => undefined)
  }
}
