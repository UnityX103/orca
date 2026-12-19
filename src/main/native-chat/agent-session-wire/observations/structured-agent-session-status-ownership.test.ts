import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import {
  deserializeAgentStatusSubject,
  parseAgentStatusSubject,
  serializeAgentStatusSubject
} from '../../../../shared/agent-status/contracts/agent-status-subject'
import {
  StructuredAgentSessionStatusOwnership,
  type StructuredAgentSessionStatusSink
} from './structured-agent-session-status-ownership'

const FIRST = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: '/w1',
  workspaceKind: 'folder'
} as const
const RECYCLED = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: 'repo-1::/workspaces/reuse-workspace-1',
  workspaceInstanceId: '5700ac36-5371-4eda-b39a-98bb61621395',
  workspaceKind: 'git-worktree'
} as const
const MOVED = { ...FIRST, workspaceId: '/w2' } as const

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; publish reads only sessionId here
const summary = { sessionId: 'session-1' } as AgentSessionStatusSummary

function setup(publish: StructuredAgentSessionStatusSink['publish']) {
  const forget = vi.fn()
  const onSubjectForgotten = vi.fn()
  const sink: StructuredAgentSessionStatusSink = { publish, forget }
  const ownership = new StructuredAgentSessionStatusOwnership(() => ({
    statusSink: () => sink,
    onSubjectForgotten
  }))
  return { ownership, forget, onSubjectForgotten }
}

describe('structured status relocation', () => {
  it('publishes recycled-workspace locations with workspaceInstanceId and round-trips canonical subjects', () => {
    const publish = vi.fn()
    const { ownership } = setup(publish)
    ownership.publish(summary, RECYCLED)
    expect(publish).toHaveBeenCalledTimes(1)
    expect(ownership.matchesLocation('session-1', RECYCLED)).toBe(true)

    const subject = publish.mock.calls[0][1]
    expect(subject).toEqual({
      kind: 'structured-session',
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'repo-1::/workspaces/reuse-workspace-1',
      workspaceKind: 'git-worktree',
      sessionId: 'session-1'
    })
    expect(deserializeAgentStatusSubject(serializeAgentStatusSubject(subject))).toEqual(subject)
    expect(
      parseAgentStatusSubject({
        ...RECYCLED,
        workspaceInstanceId: '',
        kind: 'structured-session',
        sessionId: 'session-1'
      })
    ).toBeNull()
    expect(
      parseAgentStatusSubject({
        ...RECYCLED,
        extra: 'rejected',
        kind: 'structured-session',
        sessionId: 'session-1'
      })
    ).toBeNull()
  })

  it('tells readers the old subject is gone after a relocation', () => {
    const { ownership, forget, onSubjectForgotten } = setup(() => {})
    ownership.publish(summary, FIRST)
    expect(onSubjectForgotten).not.toHaveBeenCalled()
    ownership.publish(summary, MOVED)
    expect(forget).toHaveBeenCalledTimes(1)
    expect(onSubjectForgotten).toHaveBeenCalledWith('session-1')
  })

  it('still tells readers when publishing the relocated subject throws, and leaves it not landed', () => {
    let fail = false
    const { ownership, forget, onSubjectForgotten } = setup(() => {
      if (fail) {
        throw new Error('publish failed')
      }
    })
    ownership.publish(summary, FIRST)
    fail = true
    expect(() => ownership.publish(summary, MOVED)).toThrow('publish failed')
    expect(forget).toHaveBeenCalledTimes(1)
    expect(onSubjectForgotten).toHaveBeenCalledWith('session-1')
    expect(ownership.matchesLocation('session-1', MOVED)).toBe(false)
  })
})
