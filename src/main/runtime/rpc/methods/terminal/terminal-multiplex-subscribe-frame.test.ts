import { describe, expect, it, vi } from 'vitest'
import {
  encodeTerminalStreamJson,
  type TerminalStreamOpcode
} from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import {
  TERMINAL_MULTIPLEX_MAX_ACTIVE_STREAMS_PER_CONNECTION,
  TERMINAL_MULTIPLEX_STREAM_LIMIT_ERROR
} from '../../../../../shared/terminal/stream/terminal-multiplex-flow-control'
import { forbiddenRemoteHostError } from '../../device-visibility/device-remote-host-index'
import { installMultiplexCleanup } from './terminal-multiplex-cleanup'
import type { TerminalMultiplexConnection } from './terminal-multiplex-connection'
import { installMultiplexSubscribeFrame } from './terminal-multiplex-subscribe-frame'
import type { TerminalMultiplexStream } from './terminal-stream-types'

function deferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeConnection(options?: {
  assertTerminalPtyAllowed?: (ptyId: string) => Promise<void>
  resolveLiveLeafForHandle?: (handle: string) => { ptyId: string | null } | null
}) {
  const subscribeToTerminalData = vi.fn(() => () => {})
  const registerRemoteTerminalViewSubscriber = vi.fn(() => () => {})
  const activeBinaryHandlers = new Map<number, (frame: { opcode: TerminalStreamOpcode }) => void>()
  const registerBinaryStreamHandler = vi.fn((streamId: number, handler: (frame: never) => void) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
    activeBinaryHandlers.set(streamId, handler as (frame: { opcode: TerminalStreamOpcode }) => void)
    return () => {
      if (activeBinaryHandlers.get(streamId) === handler) {
        activeBinaryHandlers.delete(streamId)
      }
    }
  })
  const streamErrors: { streamId: number; message: string }[] = []
  const emitted: unknown[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
  const state = {
    runtime: {
      isMode2031Subscribed: () => false,
      holdHeadlessTerminalThroughExit: () => () => {},
      resolveLiveLeafForHandle: options?.resolveLiveLeafForHandle ?? (() => ({ ptyId: 'pty-1' })),
      getPtyExecutionHostMetadata: () => ({ incarnationId: 'inc-1' }),
      subscribeToTerminalData,
      registerRemoteTerminalViewSubscriber,
      handleMobileSubscribe: vi.fn(async () => {}),
      handleMobileUnsubscribe: vi.fn(),
      unregisterRemoteDesktopViewer: vi.fn(),
      unregisterRemoteDesktopViewers: vi.fn(),
      readTerminal: vi.fn(async () => ({
        tail: [],
        cols: 80,
        rows: 24,
        seq: 1,
        cwd: null,
        connected: true
      })),
      serializeTerminalBuffer: vi.fn(async () => null),
      serializeAuthoritativeTerminalBuffer: vi.fn(async () => null),
      getTerminalSize: vi.fn(() => ({ cols: 80, rows: 24 })),
      getMobileDisplayMode: vi.fn(() => 'desktop-fit'),
      getLayout: vi.fn(() => ({ seq: 1 })),
      getTerminalLaunchResult: vi.fn(() => null),
      subscribeToTerminalResize: vi.fn(() => () => {}),
      subscribeToFitOverrideChanges: vi.fn(() => () => {}),
      subscribeToDriverChanges: vi.fn(() => () => {}),
      getTerminalFitOverride: vi.fn(() => null),
      getDriver: vi.fn(() => null),
      waitForTerminal: vi.fn(() => new Promise(() => {})),
      waitForTerminalExit: vi.fn(() => new Promise(() => {})),
      waitForPtyExit: vi.fn(() => new Promise(() => {}))
    },
    connectionId: 'conn-1',
    pairedDeviceId: 'dev-1',
    assertTerminalPtyAllowed: options?.assertTerminalPtyAllowed,
    viewer: { kind: 'mobile', deviceId: 'dev-1' },
    sendBinary: vi.fn(() => true),
    registerBinaryStreamHandler,
    signal: new AbortController().signal,
    emit: (event: unknown) => emitted.push(event),
    closed: false,
    cursor: 1,
    streams: new Map<number, TerminalMultiplexStream>(),
    pendingPtyWaitControllers: new Map(),
    ptyWaitAdmission: { hasRoom: () => true, acquire: async () => true, release: () => {} },
    ackTotalInFlightBytes: 0,
    ackTotalWindowBytes: 0,
    linkEstimate: { enabled: false },
    ackTotalHoldbackBytes: 0,
    ackFlushCursorStreamId: null,
    resolveMultiplex: () => {},
    multiplexClosed: Promise.resolve(),
    unregisterControlHandler: () => {},
    sendFrame: vi.fn(() => true),
    sendStreamError: (streamId: number, message: string) =>
      streamErrors.push({ streamId, message }),
    flushAllAckPendingOutput: () => {},
    handleSlotFrame: () => {}
  } as unknown as TerminalMultiplexConnection

  installMultiplexCleanup(state)
  installMultiplexSubscribeFrame(state)
  return {
    state,
    streamErrors,
    emitted,
    activeBinaryHandlers,
    subscribeToTerminalData,
    registerRemoteTerminalViewSubscriber,
    registerBinaryStreamHandler
  }
}

describe('installMultiplexSubscribeFrame async admission safety', () => {
  it('installs zero streams or registrations when the connection closes during async policy admission', async () => {
    const gate = deferred<void>()
    const ctx = makeConnection({ assertTerminalPtyAllowed: () => gate.promise })

    const subscribePromise = ctx.state.handleSubscribeFrame(
      encodeTerminalStreamJson({ streamId: 1, terminal: 'h-1' })
    )
    expect(ctx.state.pendingPtyWaitControllers.get(1)?.size).toBe(1)
    expect(ctx.activeBinaryHandlers.has(1)).toBe(true)

    ctx.state.closeMultiplex()
    gate.resolve()
    await subscribePromise

    expect(ctx.state.streams.size).toBe(0)
    expect(ctx.subscribeToTerminalData).not.toHaveBeenCalled()
    expect(ctx.registerRemoteTerminalViewSubscriber).not.toHaveBeenCalled()
    expect(ctx.activeBinaryHandlers.size).toBe(0)
    expect(ctx.state.pendingPtyWaitControllers.size).toBe(0)
    expect(ctx.streamErrors).toEqual([])
  })

  it('drops superseded slot generations and enforces stream capacity after async policy admission', async () => {
    const firstGate = deferred<void>()
    const secondGate = deferred<void>()
    let calls = 0
    const ctx = makeConnection({
      assertTerminalPtyAllowed: () => (++calls === 1 ? firstGate.promise : secondGate.promise),
      resolveLiveLeafForHandle: (h) => ({ ptyId: h === 'h-1' ? 'pty-1' : 'pty-2' })
    })

    const first = ctx.state.handleSubscribeFrame(
      encodeTerminalStreamJson({ streamId: 2, terminal: 'h-1' })
    )
    const second = ctx.state.handleSubscribeFrame(
      encodeTerminalStreamJson({ streamId: 2, terminal: 'h-2' })
    )

    // Fill connection stream slots before second finishes so capacity check runs post-await
    for (let i = 100; i < 100 + TERMINAL_MULTIPLEX_MAX_ACTIVE_STREAMS_PER_CONNECTION; i++) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
      ctx.state.streams.set(i, { streamId: i } as TerminalMultiplexStream)
    }

    firstGate.resolve()
    await first
    expect(ctx.state.streams.has(2)).toBe(false)
    expect(ctx.streamErrors).toEqual([])

    secondGate.resolve()
    await second
    expect(ctx.state.streams.has(2)).toBe(false)
    expect(ctx.streamErrors).toEqual([
      { streamId: 2, message: TERMINAL_MULTIPLEX_STREAM_LIMIT_ERROR }
    ])
    expect(ctx.emitted).toContainEqual({ type: 'end', streamId: 2 })
  })

  it('sends standard forbidden error code and end frame when policy admission rejects', async () => {
    const ctx = makeConnection({
      assertTerminalPtyAllowed: async () => {
        throw forbiddenRemoteHostError('Remote hosts are excluded for this device.')
      }
    })

    await ctx.state.handleSubscribeFrame(
      encodeTerminalStreamJson({ streamId: 9, terminal: 'h-ssh' })
    )
    expect(ctx.streamErrors).toEqual([{ streamId: 9, message: 'forbidden' }])
    expect(ctx.emitted).toContainEqual({ type: 'end', streamId: 9 })
    expect(ctx.state.streams.size).toBe(0)
    expect(ctx.activeBinaryHandlers.size).toBe(0)
  })

  it('installs zero streams or registrations when closed in the microtask gap after admission or without policy', async () => {
    // 1. With policy: close queued immediately after gate.resolve() before install runs
    const gate = deferred<void>()
    const withPolicy = makeConnection({ assertTerminalPtyAllowed: () => gate.promise })
    const p1 = withPolicy.state.handleSubscribeFrame(
      encodeTerminalStreamJson({ streamId: 11, terminal: 'h-1' })
    )
    gate.resolve()
    withPolicy.state.closeMultiplex()
    await p1
    expect(withPolicy.state.streams.size).toBe(0)
    expect(withPolicy.subscribeToTerminalData).not.toHaveBeenCalled()
    expect(withPolicy.registerRemoteTerminalViewSubscriber).not.toHaveBeenCalled()
    expect(withPolicy.activeBinaryHandlers.size).toBe(0)

    // 2. Without policy: connection already closed before synchronous install
    const withoutPolicy = makeConnection()
    withoutPolicy.state.closeMultiplex()
    await withoutPolicy.state.handleSubscribeFrame(
      encodeTerminalStreamJson({ streamId: 12, terminal: 'h-1' })
    )
    expect(withoutPolicy.state.streams.size).toBe(0)
    expect(withoutPolicy.subscribeToTerminalData).not.toHaveBeenCalled()
    expect(withoutPolicy.registerRemoteTerminalViewSubscriber).not.toHaveBeenCalled()
    expect(withoutPolicy.activeBinaryHandlers.size).toBe(0)
  })

  it('caps two concurrent admissions at 127 active streams to 128 total and rejects the second with stream limit error', async () => {
    const gate = deferred<void>()
    const ctx = makeConnection({
      assertTerminalPtyAllowed: () => gate.promise,
      resolveLiveLeafForHandle: (h) => ({ ptyId: h === 'h-a' ? 'pty-a' : 'pty-b' })
    })
    for (let i = 1; i < TERMINAL_MULTIPLEX_MAX_ACTIVE_STREAMS_PER_CONNECTION; i++) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
      ctx.state.streams.set(i, { streamId: i } as TerminalMultiplexStream)
    }
    expect(ctx.state.streams.size).toBe(TERMINAL_MULTIPLEX_MAX_ACTIVE_STREAMS_PER_CONNECTION - 1)

    const subA = ctx.state.handleSubscribeFrame(
      encodeTerminalStreamJson({ streamId: 201, terminal: 'h-a' })
    )
    const subB = ctx.state.handleSubscribeFrame(
      encodeTerminalStreamJson({ streamId: 202, terminal: 'h-b' })
    )

    gate.resolve()
    await Promise.all([subA, subB])

    expect(ctx.streamErrors).toEqual([
      { streamId: 202, message: TERMINAL_MULTIPLEX_STREAM_LIMIT_ERROR }
    ])
    expect(ctx.state.streams.size).toBe(TERMINAL_MULTIPLEX_MAX_ACTIVE_STREAMS_PER_CONNECTION)
    expect(ctx.state.streams.has(201)).toBe(true)
    expect(ctx.state.streams.has(202)).toBe(false)
    expect(ctx.emitted).toContainEqual({ type: 'end', streamId: 202 })
  })
})
