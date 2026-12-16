import { createContext, useContext } from 'react'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { MobileNativeChatImageSource } from '../visual/mobile-native-chat-image-preview'
import { useMobilePromptStash, type MobilePromptStashController } from './use-mobile-prompt-stash'

export type MobilePromptStashScope = {
  readonly connState: ConnectionState
  readonly draftScopeKey: string | null
  readonly onToast?: (message: string, durationMs?: number) => void
}

const MobilePromptStashContext = createContext<MobilePromptStashController | null>(null)

export function MobilePromptStashProvider({
  imageSource,
  scope,
  children
}: {
  imageSource: MobileNativeChatImageSource | undefined
  scope: MobilePromptStashScope | undefined
  children: React.ReactNode
}): React.JSX.Element {
  const stash = useMobilePromptStash({
    client: scope ? (imageSource?.client ?? null) : null,
    connState: scope?.connState ?? 'disconnected',
    worktreeId: scope ? (imageSource?.worktreeId ?? '') : '',
    draftScopeKey: scope?.draftScopeKey ?? null,
    onToast: scope?.onToast
  })
  return (
    <MobilePromptStashContext.Provider value={scope ? stash : null}>
      {children}
    </MobilePromptStashContext.Provider>
  )
}

export function useOptionalMobilePromptStash(): MobilePromptStashController | null {
  return useContext(MobilePromptStashContext)
}
