import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isWslHookRelayConnectionId } from '../../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import { onWslHostStatusesChanged } from '../../../wsl/host-lifecycle/wsl-host-service-instance'
import type { DeviceVisibilityRuntime } from './device-visibility-scope'
import {
  isExcludedConnectionId,
  isExcludedRemoteHostId,
  isExcludedWorkspaceId,
  isOwnWslEnvironment,
  isRecordRow,
  nonEmptyText,
  type ExcludedStoreIndex,
  type OwnWslHostLookup
} from './device-remote-host-index'
import { collectExcludedStoreIndex } from './device-remote-host-store-index'
import {
  filterRemoteHostClientEvent,
  filterRemoteHostSessionStatusEvent
} from './device-remote-host-stream-events'

export type OwnWslEnvironmentListLookup = () => Promise<readonly string[]>

export type StreamEmitWrapper = {
  wrapEmit: (emit: (chunk: unknown) => void) => (chunk: unknown) => void
  dispose: () => void
}

const HANDLED_REMOTE_HOST_STREAMS = new Set([
  'notifications.subscribe',
  'runtime.clientEvents.subscribe',
  'session.tabs.subscribeAll',
  'agentSession.subscribeStatus',
  'layout.subscribe'
])

export async function isExcludedNotificationRemoteHost(
  event: unknown,
  runtime: DeviceVisibilityRuntime,
  isOwnWslHost?: OwnWslHostLookup,
  existingIndex?: ExcludedStoreIndex
): Promise<boolean> {
  if (!isRecordRow(event)) {
    return false
  }
  for (const key of ['executionHost', 'workspaceExecutionHostId', 'hostId'] as const) {
    if (await isExcludedRemoteHostId(nonEmptyText(event[key]), isOwnWslHost)) {
      return true
    }
  }
  if (isExcludedConnectionId(nonEmptyText(event.connectionId))) {
    return true
  }
  const worktreeId = nonEmptyText(event.worktreeId) ?? nonEmptyText(event.workspaceId)
  if (!worktreeId) {
    return false
  }
  const index = existingIndex ?? (await collectExcludedStoreIndex(runtime, isOwnWslHost))
  return await isExcludedWorkspaceId(worktreeId, index, isOwnWslHost)
}

export async function createRemoteHostStreamFilter(
  runtime: DeviceVisibilityRuntime,
  methodName: string,
  options: {
    isOwnWslHost?: OwnWslHostLookup
    listOwnWslEnvironmentIds?: OwnWslEnvironmentListLookup
    signal?: AbortSignal
  }
): Promise<StreamEmitWrapper | null> {
  if (!HANDLED_REMOTE_HOST_STREAMS.has(methodName)) {
    return null
  }
  const ownWslCache = new Map<string, boolean>()
  const primeOwnWsl = async (): Promise<void> => {
    const ids = await (options.listOwnWslEnvironmentIds?.().catch(() => []) ?? Promise.resolve([]))
    ownWslCache.clear()
    for (const id of ids) {
      ownWslCache.set(id, true)
    }
  }
  await primeOwnWsl()

  const cachedIsOwnWsl: OwnWslHostLookup = async (envId) => {
    const cached = ownWslCache.get(envId)
    if (cached !== undefined) {
      return cached
    }
    const owned = await isOwnWslEnvironment(envId, options.isOwnWslHost)
    ownWslCache.set(envId, owned)
    return owned
  }

  const isExcludedHost = async (hostId: string | null | undefined): Promise<boolean> => {
    if (!hostId || hostId === 'local' || hostId === 'all' || isWslHookRelayConnectionId(hostId)) {
      return false
    }
    const parsed = parseExecutionHostId(hostId)
    if (!parsed || parsed.kind === 'local') {
      return false
    }
    return parsed.kind === 'ssh' ? true : !(await cachedIsOwnWsl(parsed.environmentId))
  }

  let index = await collectExcludedStoreIndex(runtime, cachedIsOwnWsl)
  const isExcludedWorkspace = (id: string | null | undefined): Promise<boolean> =>
    isExcludedWorkspaceId(id, index, cachedIsOwnWsl)

  let disposed = false
  const detachWsl = onWslHostStatusesChanged(() => {
    if (!disposed) {
      void primeOwnWsl().then(async () => {
        if (!disposed) {
          index = await collectExcludedStoreIndex(runtime, cachedIsOwnWsl)
        }
      })
    }
  })
  const dispose = (): void => {
    if (disposed) {
      return
    }
    disposed = true
    detachWsl()
  }
  options.signal?.addEventListener('abort', dispose, { once: true })

  const filterChunk = async (chunk: unknown): Promise<unknown> => {
    if (!isRecordRow(chunk)) {
      return chunk
    }
    if (methodName === 'notifications.subscribe') {
      if (chunk.type !== 'notification') {
        return chunk
      }
      return (await isExcludedNotificationRemoteHost(chunk, runtime, cachedIsOwnWsl, index))
        ? null
        : chunk
    }
    if (methodName === 'runtime.clientEvents.subscribe') {
      const type = nonEmptyText(chunk.type)
      if (type === 'reposChanged' || type === 'worktreesChanged' || type === 'sshStateChanged') {
        index = await collectExcludedStoreIndex(runtime, cachedIsOwnWsl)
      }
      return await filterRemoteHostClientEvent(chunk, index, isExcludedHost, isExcludedWorkspace)
    }
    if (methodName === 'session.tabs.subscribeAll') {
      if (chunk.type === 'census' && Array.isArray(chunk.snapshots)) {
        const snapshots: unknown[] = []
        for (const snap of chunk.snapshots) {
          if (isRecordRow(snap) && !(await isExcludedWorkspace(nonEmptyText(snap.worktree)))) {
            snapshots.push(snap)
          }
        }
        return { ...chunk, snapshots }
      }
      if (chunk.type === 'updated' && typeof chunk.worktree === 'string') {
        return (await isExcludedWorkspace(chunk.worktree)) ? null : chunk
      }
      return chunk
    }
    if (methodName === 'agentSession.subscribeStatus') {
      return await filterRemoteHostSessionStatusEvent(chunk, isExcludedHost, isExcludedWorkspace)
    }
    if (methodName === 'layout.subscribe') {
      if (
        (chunk.type === 'snapshot' || chunk.type === 'records') &&
        Array.isArray(chunk.workspaces)
      ) {
        const workspaces: unknown[] = []
        for (const entry of chunk.workspaces) {
          if (isRecordRow(entry) && !(await isExcludedWorkspace(nonEmptyText(entry.key)))) {
            workspaces.push(entry)
          }
        }
        return { ...chunk, workspaces }
      }
      if (typeof chunk.key === 'string') {
        return (await isExcludedWorkspace(chunk.key)) ? null : chunk
      }
    }
    return chunk
  }

  return {
    wrapEmit: (emit) => {
      // Strict FIFO async queue preserves arrival order when resolving stateless own-WSL ownership.
      let tail = Promise.resolve()
      return (chunk: unknown) => {
        tail = tail
          .then(async () => {
            if (isRecordRow(chunk) && chunk.type === 'end') {
              emit(chunk)
              dispose()
              return
            }
            if (disposed) {
              return
            }
            const next = await filterChunk(chunk)
            if (!disposed && next !== null) {
              emit(next)
            }
          })
          .catch(() => undefined)
      }
    },
    dispose
  }
}
