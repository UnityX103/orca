import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NotificationPushCoverageParams } from '#shared/rpc-contract/notifications/notifications-params'
import type { MobilePushDeliveryMode } from './mobile-push-delivery-policy'
import { PushDispatcher, type PushDispatcherRegistry } from './push-dispatcher'
import type { ExecutionHostPushCoverage, MirrorCoverage } from './push-burst-slots'
import type { PushGatewayClient, PushSendNotification } from './push-gateway-client'
import { parseMobilePushRegistration } from '../../../shared/notifications/mobile-push-contract'
import { TerminalAgentPhonePush } from './notifications/terminal-agent-phone-push'
import { createStructuredAttentionMobileDelivery } from '../agent-session/lifecycle/structured-agent-session-mobile-attention'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { getDefaultNotificationSettings } from '../../../shared/notifications/notification-settings-defaults'

describe('PushDispatcher', () => {
  const NOW = Date.UTC(2026, 0, 1)
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function start(deliveryMode: MobilePushDeliveryMode, coverage?: ExecutionHostPushCoverage) {
    const sent: PushSendNotification[] = []
    const sentTo: string[] = []
    const client: Pick<PushGatewayClient, 'send'> = {
      send: async ({ registrationIds, notification }) => {
        sent.push(notification)
        sentTo.push(...registrationIds)
        return {
          ok: true,
          results: registrationIds.map((registrationId) => ({ registrationId, status: 'queued' }))
        }
      }
    }
    const devices: ReturnType<PushDispatcherRegistry['listDevices']>[number][] = [
      {
        deviceId: 'phone-1',
        pushRegistration: {
          registrationId: 'reg-1',
          tokenDigest: 'phone-digest',
          filter: { onlyWhenDesktopAway: false },
          expiresAt: NOW + 60_000
        }
      }
    ]
    const dispatcher = new PushDispatcher({
      client,
      registry: { listDevices: () => devices, setPushRegistration: () => true },
      deliveryMode,
      coverage
    })
    dispatcher.start()
    return { dispatcher, sent, sentTo, devices }
  }

  it("does not tell an older mirror that another pane's push covered this question", async () => {
    const { dispatcher } = start('full')
    const question = {
      type: 'notification',
      source: 'agent-task-complete',
      agentState: 'blocked',
      worktreeId: 'repo',
      notificationEpoch: 'epoch-1',
      title: 'Needs input',
      body: 'Continue?',
      emittedAt: NOW,
      agentTurnId: 'turn'
    } as const
    const request = NotificationPushCoverageParams.parse({
      subject: 'repo',
      tokenDigests: ['phone-digest'],
      alertId: 'blocked:turn:tab:b'
    })

    dispatcher.enqueue({ ...question, paneKey: 'tab:a', notificationSeq: 1 })
    expect(await dispatcher.coveredTokenDigests(request)).toEqual({ coveredTokenDigests: [] })
    dispatcher.enqueue({ ...question, paneKey: 'tab:b', notificationSeq: 2 })
    expect(await dispatcher.coveredTokenDigests(request)).toEqual({
      coveredTokenDigests: ['phone-digest']
    })
  })

  it('does not send a dismissed mirrored alert after coverage resolves', async () => {
    let resolveCoverage: (covered: MirrorCoverage) => void = () => {}
    const pending = new Promise<MirrorCoverage>((resolve) => {
      resolveCoverage = resolve
    })
    const { dispatcher, sent } = start('full', { ask: () => pending })
    const alert = {
      type: 'notification',
      source: 'agent-task-complete',
      title: 'repo',
      body: 'done',
      worktreeId: 'repo',
      paneKey: 'pane-1',
      executionHost: 'runtime:env-1',
      notificationId: 'agent:repo:pane-1:1000',
      notificationEpoch: 'epoch-1',
      agentState: 'done',
      emittedAt: NOW,
      desktopAway: true
    } as const

    dispatcher.enqueue({ ...alert, notificationSeq: 1 })
    dispatcher.enqueue({ ...alert, notificationSeq: 3 })
    dispatcher.enqueue({
      type: 'dismiss',
      notificationId: alert.notificationId,
      notificationEpoch: 'epoch-1',
      notificationSeq: 4,
      dismissedDelivery: {
        notificationId: alert.notificationId,
        notificationEpoch: 'epoch-1',
        notificationSeq: 1
      }
    })
    resolveCoverage({ digests: new Set(), receipts: new Map() })
    await new Promise(setImmediate)

    expect(sent.map((n) => [n.kind ?? 'alert', n.notificationSeq])).toEqual([
      ['dismiss', 1],
      ['alert', 3]
    ])
  })

  it.each([
    [false, ['reg-1']],
    [true, ['reg-1', 'reg-away', 'reg-legacy-away']],
    [undefined, ['reg-1', 'reg-away', 'reg-legacy-away']]
  ])(
    'holds only away-only phones while a desktop is active on the execution host (away: %s)',
    async (desktopAway, expected) => {
      const { dispatcher, devices, sentTo } = start('full', {
        ask: async () => ({ digests: new Set(), receipts: new Map(), desktopAway })
      })
      const away = { filter: { onlyWhenDesktopAway: true }, expiresAt: NOW + 60_000 }
      devices.push(
        {
          deviceId: 'phone-2',
          pushRegistration: { ...away, registrationId: 'reg-away', tokenDigest: 'away-digest' }
        },
        {
          deviceId: 'phone-3',
          pushRegistration: { ...away, registrationId: 'reg-legacy-away' }
        }
      )

      dispatcher.enqueue({
        type: 'notification',
        source: 'agent-task-complete',
        title: 'repo',
        body: 'done',
        worktreeId: 'repo',
        paneKey: 'pane-1',
        executionHost: 'runtime:env-1',
        agentState: 'done',
        emittedAt: NOW,
        desktopAway: true,
        notificationSeq: 1,
        notificationEpoch: 'epoch-1'
      })
      await new Promise(setImmediate)

      expect(sentTo).toEqual(expected)
    }
  )

  it.each([
    ['redacted', 'agent:repo-1%3A%3A%2FUsers%2Falice%2Fsecret-repo:pane-1:1767225600000'],
    ['full', 'agent-attention:local%00%00new:retry:question:q1'],
    ['disabled', 'agent-attention:local%00%00new:retry:question:q1']
  ] as const)('redacts private payloads in %s mode', (deliveryMode, notificationId) => {
    const { dispatcher, sent } = start(deliveryMode)
    dispatcher.enqueue({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'secret-repo / feat-billing',
      body: 'Updated src/billing/invoice.ts and ran pnpm test',
      worktreeId: 'repo-1::/Users/alice/secret-repo',
      paneKey: 'pane-1',
      executionHost: 'runtime:env-1',
      notificationId,
      emittedAt: NOW,
      desktopAway: true,
      notificationSeq: 1,
      notificationEpoch: 'epoch'
    })

    if (deliveryMode === 'disabled') {
      expect(sent).toEqual([])
      return
    }
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      title: 'Orca',
      body: 'An agent finished. Open Orca to view.'
    })
    expect(sent[0]).not.toHaveProperty('worktreeId')
    expect(sent[0]).not.toHaveProperty('paneKey')
    expect(sent[0]).not.toHaveProperty('executionHost')
    expect(JSON.stringify(sent[0])).not.toContain('secret-repo')
    expect(JSON.stringify(sent[0])).not.toContain('pane-1')

    // A dismiss push must carry the same opaque id so the phone clears the alert it matches.
    dispatcher.enqueue({
      type: 'dismiss',
      notificationId,
      notificationSeq: 2,
      notificationEpoch: 'epoch'
    })
    expect(sent).toHaveLength(2)
    expect(sent[0].notificationId).toBe(
      {
        full: 'redacted:8de07c5fe31c02e29fe5f12b80c26b6fcd38b810bd5b0065f9c5f3fc89701f04',
        redacted: 'redacted:89b049fefa1d82e192d8ce12945a61cd4cd66fb86da223f77e1f3a6609147bd5'
      }[deliveryMode]
    )
    expect(sent[1].notificationId).toBe(sent[0].notificationId)
    expect(JSON.stringify(sent[1])).not.toContain('secret-repo')
  })

  it('uses accurate redacted copy for needs-input agents and non-agent sources', () => {
    const sent: PushSendNotification[] = []
    const client: Pick<PushGatewayClient, 'send'> = {
      send: async ({ registrationIds, notification }) => {
        sent.push(notification)
        return {
          ok: true,
          results: registrationIds.map((registrationId) => ({ registrationId, status: 'queued' }))
        }
      }
    }
    const devices = [
      {
        deviceId: 'phone-1',
        pushRegistration: {
          registrationId: 'reg-1',
          filter: { onlyWhenDesktopAway: false },
          expiresAt: NOW + 60_000
        }
      }
    ]
    const dispatcher = new PushDispatcher({
      client,
      registry: { listDevices: () => devices, setPushRegistration: () => true },
      deliveryMode: 'redacted'
    })
    dispatcher.start()

    dispatcher.enqueue({
      type: 'notification',
      source: 'agent-task-complete',
      agentState: 'waiting',
      title: 'secret-repo',
      body: 'Approve bash command?',
      desktopAway: true,
      notificationSeq: 1,
      notificationEpoch: 'epoch'
    })
    dispatcher.enqueue({
      type: 'notification',
      source: 'terminal-bell',
      title: 'secret-repo',
      body: 'Bell rang',
      desktopAway: true,
      notificationSeq: 2,
      notificationEpoch: 'epoch'
    })
    dispatcher.enqueue({
      type: 'notification',
      source: 'plugin',
      title: 'my-plugin: Alert',
      body: 'Secret details',
      desktopAway: true,
      notificationSeq: 3,
      notificationEpoch: 'epoch'
    })

    expect(
      sent.map((item) => ({ source: item.source, agentState: item.agentState, body: item.body }))
    ).toEqual([
      {
        source: 'agent-task-complete',
        agentState: 'needs-input',
        body: 'An agent needs your attention. Open Orca to view.'
      },
      {
        source: 'terminal-bell',
        agentState: null,
        body: 'New notification. Open Orca to view.'
      },
      {
        source: 'plugin',
        agentState: null,
        body: 'New notification. Open Orca to view.'
      }
    ])
  })

  it('drops remote-host pushes when excludeRemoteHosts is enabled while preserving local and own-WSL alerts', async () => {
    expect(
      parseMobilePushRegistration({
        registrationId: 'reg-1',
        filter: { excludeRemoteHosts: true },
        expiresAt: NOW + 60_000
      })?.filter
    ).toEqual({ excludeRemoteHosts: true })
    expect(
      parseMobilePushRegistration({
        registrationId: 'reg-1',
        filter: { excludeRemoteHosts: 'yes' },
        expiresAt: NOW + 60_000
      })
    ).toBeUndefined()

    const deliveries: { registrationIds: readonly string[]; notification: PushSendNotification }[] =
      []
    const coverageAsked: { executionHost: string; tokenDigests: readonly string[] }[] = []
    const client: Pick<PushGatewayClient, 'send'> = {
      send: async ({ registrationIds, notification }) => {
        deliveries.push({ registrationIds, notification })
        return {
          ok: true,
          results: registrationIds.map((registrationId) => ({ registrationId, status: 'queued' }))
        }
      }
    }
    const devices = [
      {
        deviceId: 'phone-excluded',
        pushRegistration: {
          registrationId: 'reg-excluded',
          tokenDigest: 'digest-excluded',
          filter: { onlyWhenDesktopAway: false, excludeRemoteHosts: true },
          expiresAt: NOW + 60_000
        }
      },
      {
        deviceId: 'phone-all',
        pushRegistration: {
          registrationId: 'reg-all',
          tokenDigest: 'digest-all',
          filter: { onlyWhenDesktopAway: false },
          expiresAt: NOW + 60_000
        }
      }
    ]
    const dispatcher = new PushDispatcher({
      client,
      registry: { listDevices: () => devices, setPushRegistration: () => true },
      isOwnWslHost: async (environmentId) => environmentId === 'wsl-ubuntu',
      coverage: {
        ask: async (executionHost, request) => {
          coverageAsked.push({ executionHost, tokenDigests: [...request.tokenDigests] })
          return { digests: new Set<string>(), receipts: new Map<string, string>() }
        }
      }
    })
    dispatcher.start()

    // 1. Local event reaches both phones.
    dispatcher.enqueue({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Local',
      body: 'Local done',
      workspaceExecutionHostId: 'local',
      desktopAway: true,
      notificationSeq: 1,
      notificationEpoch: 'epoch'
    })
    // 2. Own local WSL event reaches both phones.
    dispatcher.enqueue({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'WSL',
      body: 'WSL done',
      executionHost: 'runtime:wsl-ubuntu',
      workspaceExecutionHostId: 'runtime:wsl-ubuntu',
      desktopAway: true,
      notificationSeq: 2,
      notificationEpoch: 'epoch'
    })
    // 3. Mirrored remote paired server event skips phone-excluded and its coverage check.
    dispatcher.enqueue({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Mac',
      body: 'Mac done',
      executionHost: 'runtime:mac-1',
      workspaceExecutionHostId: 'runtime:mac-1',
      desktopAway: true,
      notificationSeq: 3,
      notificationEpoch: 'epoch'
    })
    // 4. SSH remote workspace event skips phone-excluded.
    dispatcher.enqueue({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'SSH',
      body: 'SSH done',
      workspaceExecutionHostId: 'ssh:box-1',
      desktopAway: true,
      notificationSeq: 4,
      notificationEpoch: 'epoch'
    })

    await vi.waitFor(() => expect(deliveries).toHaveLength(4))
    const byTitle = new Map(deliveries.map((d) => [d.notification.title, d.registrationIds]))
    expect(byTitle.get('Local')).toEqual(['reg-excluded', 'reg-all'])
    expect(byTitle.get('WSL')).toEqual(['reg-excluded', 'reg-all'])
    expect(byTitle.get('Mac')).toEqual(['reg-all'])
    expect(byTitle.get('SSH')).toEqual(['reg-all'])
    expect(coverageAsked).toEqual([
      { executionHost: 'runtime:wsl-ubuntu', tokenDigests: ['digest-excluded', 'digest-all'] },
      { executionHost: 'runtime:mac-1', tokenDigests: ['digest-all'] }
    ])
  })

  it('reports a phone covered when the gateway takes the push on its retry', async () => {
    const devices = [
      {
        deviceId: 'phone',
        pushRegistration: {
          registrationId: 'reg',
          tokenDigest: 'digest',
          filter: { onlyWhenDesktopAway: false },
          expiresAt: NOW + 60_000
        }
      }
    ]
    let sends = 0
    const client: Pick<PushGatewayClient, 'send'> = {
      send: async ({ registrationIds }) =>
        ++sends === 1
          ? { ok: false, reason: 'unreachable' }
          : {
              ok: true,
              results: registrationIds.map((registrationId) => ({
                registrationId,
                status: 'queued'
              }))
            }
    }
    let retry: (() => void) | undefined
    const dispatcher = new PushDispatcher({
      client,
      registry: { listDevices: () => devices, setPushRegistration: () => true },
      scheduleRetry: (run) => {
        retry = run
      }
    })
    dispatcher.start()
    dispatcher.enqueue({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Done',
      body: 'Agent finished',
      worktreeId: 'wt',
      emittedAt: NOW,
      desktopAway: true,
      notificationSeq: 1,
      notificationEpoch: 'epoch'
    })
    // A mirroring desktop asks while the first send has failed and the retry is pending.
    const covered = dispatcher.coveredTokenDigests({ subject: 'wt', tokenDigests: ['digest'] })
    await vi.waitFor(() => expect(retry).toBeDefined())
    retry!()
    expect(await covered).toEqual({ coveredTokenDigests: ['digest'] })
    expect(sends).toBe(2)
  })

  it('enforces desktop excludesRemoteHostsForDevice for older phones without filter.excludeRemoteHosts and rechecks on retry', async () => {
    // Official store app registration has NO excludeRemoteHosts flag in registration.filter.
    const devices = [
      {
        deviceId: 'phone-a',
        pushRegistration: {
          registrationId: 'reg-a',
          tokenDigest: 'digest-a',
          filter: { onlyWhenDesktopAway: false },
          expiresAt: NOW + 60_000
        }
      },
      {
        deviceId: 'phone-b',
        pushRegistration: {
          registrationId: 'reg-b',
          tokenDigest: 'digest-b',
          filter: { onlyWhenDesktopAway: false },
          expiresAt: NOW + 60_000
        }
      }
    ]
    const excludedDevices = new Set<string>(['phone-a'])
    const coverageAsked: { executionHost: string; tokenDigests: string[] }[] = []
    const deliveries: { registrationIds: readonly string[]; title: string }[] = []
    let failFirstRemote = false
    let retryFn: (() => void) | undefined

    const dispatcher = new PushDispatcher({
      client: {
        send: async ({ registrationIds, notification }) => {
          if (failFirstRemote && notification.title === 'RetryMac') {
            failFirstRemote = false
            return { ok: false, reason: 'unreachable' }
          }
          deliveries.push({ registrationIds, title: notification.title })
          return {
            ok: true,
            results: registrationIds.map((registrationId) => ({ registrationId, status: 'queued' }))
          }
        }
      },
      registry: { listDevices: () => devices, setPushRegistration: () => true },
      isOwnWslHost: async (id) => id === 'wsl-own',
      excludesRemoteHostsForDevice: (id) => excludedDevices.has(id),
      scheduleRetry: (run) => {
        retryFn = run
      },
      coverage: {
        ask: async (executionHost, req) => {
          coverageAsked.push({ executionHost, tokenDigests: req.tokenDigests })
          return { digests: new Set<string>(), receipts: new Map<string, string>() }
        }
      }
    })
    dispatcher.start()

    // Old phone-a excluded by desktop policy skips remote push & coverage.ask, while keeping local & own WSL.
    dispatcher.enqueue({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Local',
      body: 'Local done',
      workspaceExecutionHostId: 'local',
      desktopAway: true,
      notificationSeq: 1,
      notificationEpoch: 'e1'
    })
    dispatcher.enqueue({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'OwnWSL',
      body: 'WSL done',
      executionHost: 'runtime:wsl-own',
      workspaceExecutionHostId: 'runtime:wsl-own',
      desktopAway: true,
      notificationSeq: 2,
      notificationEpoch: 'e1'
    })
    dispatcher.enqueue({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'RemoteMac',
      body: 'Remote done',
      executionHost: 'runtime:remote-mac',
      workspaceExecutionHostId: 'runtime:remote-mac',
      desktopAway: true,
      notificationSeq: 3,
      notificationEpoch: 'e1'
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(3))
    expect(deliveries.find((d) => d.title === 'Local')?.registrationIds).toEqual(['reg-a', 'reg-b'])
    expect(deliveries.find((d) => d.title === 'OwnWSL')?.registrationIds).toEqual([
      'reg-a',
      'reg-b'
    ])
    expect(deliveries.find((d) => d.title === 'RemoteMac')?.registrationIds).toEqual(['reg-b'])
    expect(coverageAsked).toEqual([
      { executionHost: 'runtime:wsl-own', tokenDigests: ['digest-a', 'digest-b'] },
      { executionHost: 'runtime:remote-mac', tokenDigests: ['digest-b'] }
    ])

    // Dual-device retry recheck: both devices open initially -> attempt 0 unreachable -> phone-a enables excludeRemoteHosts before retry.
    excludedDevices.clear()
    failFirstRemote = true
    dispatcher.enqueue({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'RetryMac',
      body: 'Retry done',
      executionHost: 'runtime:remote-mac',
      workspaceExecutionHostId: 'runtime:remote-mac',
      desktopAway: true,
      notificationSeq: 4,
      notificationEpoch: 'e1'
    })
    await vi.waitFor(() => expect(retryFn).toBeDefined())
    excludedDevices.add('phone-a')
    retryFn!()
    await vi.waitFor(() => expect(deliveries.some((d) => d.title === 'RetryMac')).toBe(true))
    expect(deliveries.find((d) => d.title === 'RetryMac')?.registrationIds).toEqual(['reg-b'])
  })

  it('attributes wsl: terminal hooks as local and propagates structured attention top-level host fields', () => {
    const dispatchedTerminal: Record<string, unknown>[] = []
    let timerCb: (() => void) | undefined
    const hookRow: AgentStatusIpcPayload = {
      paneKey: 'pane-wsl',
      worktreeId: 'repo-1::wt-wsl',
      connectionId: 'wsl:Ubuntu',
      agentType: 'codex',
      state: 'waiting',
      prompt: '',
      stateStartedAt: NOW,
      receivedAt: NOW
    }
    const phonePush = new TerminalAgentPhonePush({
      onHostStop: () => () => {},
      hasWindow: () => false,
      isWorkspaceMuted: () => false,
      readNotificationSettings: () => undefined,
      readWorkspaceLabels: () => ({ repoLabel: 'repo-1', worktreeLabel: 'wt-wsl' }),
      readOrchestration: () => undefined,
      readTerminalTitle: () => null,
      readHookRow: () => hookRow,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
      dispatch: (event) => dispatchedTerminal.push(event as unknown as Record<string, unknown>),
      onClientEvent: () => () => {},
      setTimer: (run) => {
        timerCb = run
        return { cancel: () => {} }
      },
      now: () => NOW
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
    phonePush.observe({
      kind: 'moved',
      paneKey: 'pane-wsl',
      workspace: { worktreeId: 'repo-1::wt-wsl' },
      from: 'working',
      to: 'needs-you',
      transition: 'needs-input'
    } as never)
    timerCb?.()
    expect(dispatchedTerminal).toHaveLength(1)
    expect(dispatchedTerminal[0]?.workspaceExecutionHostId).toBe('local')

    const dispatchedStructured: Record<string, unknown>[] = []
    const structured = createStructuredAttentionMobileDelivery({
      readNotificationSettings: () => ({
        ...getDefaultNotificationSettings(),
        enabled: true,
        agentTaskComplete: true,
        agentNeedsInput: true,
        terminalBell: false,
        sound: true,
        notifyHiddenWorkspaces: true
      }),
      readWorkspaceLabels: () => ({ repoLabel: 'repo', worktreeLabel: 'main' }),
      isMuted: () => false,
      readOrchestration: () => undefined,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
      dispatch: (event) => dispatchedStructured.push(event as unknown as Record<string, unknown>),
      reconcile: () => {},
      now: () => NOW
    })
    structured.deliver(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
      {
        type: 'completion',
        completion: {
          sessionId: 'sess-1',
          turnId: 'turn-1',
          requestId: 'req-1',
          outcome: 'success',
          journalCursor: { epoch: 'e1', sequence: 1 },
          scope: {
            workspaceId: 'repo-remote::wt',
            executionHostId: 'runtime:remote-mac',
            wslDistro: null
          }
        }
      } as never,
      undefined
    )
    expect(dispatchedStructured).toHaveLength(1)
    expect(dispatchedStructured[0]?.workspaceExecutionHostId).toBe('runtime:remote-mac')
    expect(dispatchedStructured[0]?.executionHost).toBe('runtime:remote-mac')
  })
})
