import {
  TerminalStreamOpcode,
  decodeTerminalStreamJson
} from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import {
  TERMINAL_MULTIPLEX_MAX_ACTIVE_STREAMS_PER_CONNECTION,
  TERMINAL_MULTIPLEX_STREAM_LIMIT_ERROR
} from '../../../../../shared/terminal/stream/terminal-multiplex-flow-control'
import { TerminalMultiplexSubscribeFrame } from './stream-schemas'
import type { TerminalMultiplexConnection } from './terminal-multiplex-connection'
import { canonicalMobileViewportClient } from './terminal-input-delivery'
import { resolveMultiplexSubscribePty } from './terminal-multiplex-subscribe-resolution'
import { initializeMultiplexStream } from './terminal-multiplex-stream-initialization'
import { publishMultiplexInitialSnapshot } from './terminal-multiplex-initial-snapshot'
import { activateMultiplexStream } from './terminal-multiplex-live-stream'
import type { TerminalMultiplexStream } from './terminal-stream-types'

const subscribeSlotGenerations = new WeakMap<TerminalMultiplexConnection, Map<number, number>>()

function bumpSlotGeneration(state: TerminalMultiplexConnection, streamId: number): number {
  let generations = subscribeSlotGenerations.get(state)
  if (!generations) {
    generations = new Map()
    subscribeSlotGenerations.set(state, generations)
  }
  const next = (generations.get(streamId) ?? 0) + 1
  generations.set(streamId, next)
  return next
}

function isCurrentSlotGeneration(
  state: TerminalMultiplexConnection,
  streamId: number,
  generation: number
): boolean {
  return subscribeSlotGenerations.get(state)?.get(streamId) === generation
}

function admissionErrorCode(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    error.code.length > 0
  ) {
    return error.code
  }
  return 'forbidden'
}

/**
 * Synchronous final admission gate called in the exact same turn as `initializeMultiplexStream`
 * so no close, unsubscribe, generation bump, or concurrent slot claim can interleave before `streams.set`.
 */
function claimMultiplexStreamSlotSync(
  state: TerminalMultiplexConnection,
  streamId: number,
  generation: number,
  waitSignal?: AbortSignal
): boolean {
  if (
    state.closed ||
    state.signal?.aborted ||
    waitSignal?.aborted ||
    !isCurrentSlotGeneration(state, streamId, generation)
  ) {
    return false
  }
  state.detachStream(streamId, null)
  if (state.streams.size >= TERMINAL_MULTIPLEX_MAX_ACTIVE_STREAMS_PER_CONNECTION) {
    state.sendStreamError(streamId, TERMINAL_MULTIPLEX_STREAM_LIMIT_ERROR)
    state.emit({ type: 'end', streamId })
    return false
  }
  return true
}

export function installMultiplexSubscribeFrame(state: TerminalMultiplexConnection): void {
  state.handleSubscribeFrame = async (payload) => {
    const raw = decodeTerminalStreamJson<unknown>(payload)
    const parsed = TerminalMultiplexSubscribeFrame.safeParse(raw)
    if (!parsed.success) {
      return
    }
    const canonicalClient = canonicalMobileViewportClient(parsed.data.client, state.pairedDeviceId)
    const request =
      canonicalClient === parsed.data.client
        ? parsed.data
        : { ...parsed.data, client: canonicalClient }
    const generation = bumpSlotGeneration(state, request.streamId)
    const resolution = resolveMultiplexSubscribePty(state, request)
    const ptyId =
      typeof resolution === 'string' || resolution === null ? resolution : await resolution
    if (
      !ptyId ||
      state.closed ||
      state.signal?.aborted ||
      !isCurrentSlotGeneration(state, request.streamId, generation)
    ) {
      return
    }

    let waitSignal: AbortSignal | undefined
    let releasePendingSlot: (() => void) | undefined
    if (state.assertTerminalPtyAllowed) {
      const waitController = new AbortController()
      waitSignal = waitController.signal
      const pendingControllers = state.pendingPtyWaitControllers.get(request.streamId) ?? new Set()
      pendingControllers.add(waitController)
      state.pendingPtyWaitControllers.set(request.streamId, pendingControllers)
      // Keep cancellable slot ownership during async policy admission until synchronous install takes over.
      const unregisterPendingHandler = state.registerBinaryStreamHandler(
        request.streamId,
        (frame) => {
          if (frame.opcode === TerminalStreamOpcode.Unsubscribe) {
            state.cancelPendingPtyWaits(request.streamId)
            state.detachStream(request.streamId, null)
          }
        }
      )
      releasePendingSlot = () => {
        const current = state.pendingPtyWaitControllers.get(request.streamId)
        current?.delete(waitController)
        if (current?.size === 0) {
          state.pendingPtyWaitControllers.delete(request.streamId)
        }
        unregisterPendingHandler()
      }
      try {
        await state.assertTerminalPtyAllowed(ptyId)
      } catch (error) {
        releasePendingSlot()
        if (
          !state.closed &&
          !state.signal?.aborted &&
          !waitController.signal.aborted &&
          isCurrentSlotGeneration(state, request.streamId, generation)
        ) {
          state.sendStreamError(request.streamId, admissionErrorCode(error))
          state.emit({ type: 'end', streamId: request.streamId })
        }
        return
      }
    }

    // Same synchronous segment: release temporary slot guard, re-check liveness/generation/capacity, and install immediately.
    releasePendingSlot?.()
    if (!claimMultiplexStreamSlotSync(state, request.streamId, generation, waitSignal)) {
      return
    }
    const incarnationId = state.runtime.getPtyExecutionHostMetadata(ptyId).incarnationId
    let stream: TerminalMultiplexStream | null = null
    let installedStream: TerminalMultiplexStream | null = null
    try {
      stream = await initializeMultiplexStream(state, request, ptyId, (installed) => {
        installedStream = installed
      })
    } catch (error) {
      if (!installedStream) {
        throw error
      }
      if (state.streams.get(request.streamId) !== installedStream) {
        return
      }
      state.detachStream(request.streamId, null)
      state.sendStreamError(
        request.streamId,
        error instanceof Error ? error.message : String(error)
      )
      state.emit({ type: 'end', streamId: request.streamId })
      return
    }
    if (!stream) {
      return
    }
    try {
      const published = await publishMultiplexInitialSnapshot(state, request, stream, incarnationId)
      if (!published) {
        return
      }
      activateMultiplexStream(state, request, stream, published)
    } catch (error) {
      // A successor may already own the reused stream ID; never tear it down here.
      if (state.streams.get(request.streamId) !== stream) {
        return
      }
      state.detachStream(request.streamId, null)
      state.sendStreamError(
        request.streamId,
        error instanceof Error ? error.message : String(error)
      )
      state.emit({ type: 'end', streamId: request.streamId })
    }
  }
}
