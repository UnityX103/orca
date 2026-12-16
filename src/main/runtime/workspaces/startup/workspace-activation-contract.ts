import type { RuntimeNavigationTarget } from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import type { Worktree } from '../../../../shared/worktree/types'
import { ownsHostReadMarks } from '../../../bots/team-share/teammate-rules'
import { worktreeRowTarget } from '../../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RpcCallerScope } from '../../rpc/callers/rpc-caller-scope'

export type HostWindowOutcome = 'requested' | 'none' | 'unavailable'

export type ActivateManagedWorktreeOptions = {
  notifyClients?: boolean
  clientKind?: 'mobile' | 'runtime'
  navigation?: RuntimeNavigationTarget
  expectedInstanceId?: string
  checkRecycleInstance?: boolean
  /** Whose read clears the unread mark: a teammate's leaves the owner's (rule 6). */
  reader?: RpcCallerScope | undefined
}

export type ActivateManagedWorktreeResult = {
  repoId: string
  worktreeId: string
  activated: boolean
  /** unsupported-headless means no renderer holds wake records; clients must not claim agents resumed. */
  sleepingAgentWake: 'requested' | 'unsupported-headless' | 'not-applicable'
  /** Request delivery to the host window, without an acknowledgement of navigation. */
  hostWindow?: HostWindowOutcome
}

export function clearUnreadOnNonHostActivation(
  store: RuntimeStore | null,
  worktree: Worktree,
  targetsHost: boolean,
  reader: RpcCallerScope | undefined,
  notifyWorktreesChanged: (repoId: string) => void
): void {
  const target = store ? worktreeRowTarget(store, worktree) : undefined
  if (
    !targetsHost &&
    ownsHostReadMarks(reader) &&
    target &&
    store?.getWorktreeMetaForHost?.(target.id, target.hostId)?.isUnread
  ) {
    // Mobile/web activation bypasses renderer selection, so main must acknowledge unread state.
    store.setWorktreeMeta(target, { isUnread: false })
    notifyWorktreesChanged(worktree.repoId)
  }
}
