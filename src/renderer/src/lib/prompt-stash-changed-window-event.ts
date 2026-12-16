import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'

export type PromptStashChangedDetail = {
  readonly hostId: ExecutionHostId
  readonly workspaceId?: string
}

const EVENT_NAME = 'orca:prompt-stash-changed'

function parsePromptStashChangedDetail(raw: unknown): PromptStashChangedDetail | null {
  if (typeof raw !== 'object' || raw === null) {
    return null
  }
  const hostValue = 'hostId' in raw ? raw.hostId : undefined
  const parsedHost = typeof hostValue === 'string' ? parseExecutionHostId(hostValue) : null
  if (!parsedHost) {
    return null
  }
  const workspaceValue = 'workspaceId' in raw ? raw.workspaceId : undefined
  return {
    hostId: parsedHost.id,
    ...(typeof workspaceValue === 'string' && workspaceValue ? { workspaceId: workspaceValue } : {})
  }
}

export function emitPromptStashChangedWindowEvent(
  hostId: ExecutionHostId,
  workspaceId?: string
): void {
  if (typeof window === 'undefined') {
    return
  }
  window.dispatchEvent(
    new CustomEvent<PromptStashChangedDetail>(EVENT_NAME, {
      detail: { hostId, ...(workspaceId ? { workspaceId } : {}) }
    })
  )
}

export function onPromptStashChanged(
  listener: (detail: PromptStashChangedDetail) => void,
  hostId?: ExecutionHostId
): () => void {
  if (typeof window === 'undefined') {
    return () => {}
  }
  const handler = (event: Event): void => {
    if (!(event instanceof CustomEvent)) {
      return
    }
    const detail = parsePromptStashChangedDetail(event.detail)
    if (!detail) {
      return
    }
    if (hostId && detail.hostId !== hostId) {
      return
    }
    listener(detail)
  }
  window.addEventListener(EVENT_NAME, handler)
  return () => window.removeEventListener(EVENT_NAME, handler)
}
