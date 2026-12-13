import type { DeviceAccessPolicy } from '../../../../shared/remote-runtime/pairing/device-access-policy'
import {
  folderWorkspaceKey,
  workspaceKeyOfRow,
  type WorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { botOwnerOf } from '../../../bots/bot-workspace-place'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { AgentWorkspaceSet } from '../../workspaces/process-listing/agent-workspace-set'

export type DeviceWorkspaceScope = {
  allowedBotIds: ReadonlySet<string>
  workspaceKeys: ReadonlySet<WorkspaceKey>
  repoIds: ReadonlySet<string>
  groupIds: ReadonlySet<string>
  botIdByWorkspaceKey: ReadonlyMap<WorkspaceKey, string>
}

export const EMPTY_DEVICE_WORKSPACE_SCOPE: DeviceWorkspaceScope = {
  allowedBotIds: new Set(),
  workspaceKeys: new Set(),
  repoIds: new Set(),
  groupIds: new Set(),
  botIdByWorkspaceKey: new Map()
}

export type DeviceVisibilityRuntime = Pick<OrcaRuntimeService, 'readAgentWorkspaceSet' | 'bots'> & {
  requireStore?: () => RuntimeStore
}

function safeStore(runtime: DeviceVisibilityRuntime): RuntimeStore | null {
  try {
    return runtime.requireStore?.() ?? null
  } catch {
    return null
  }
}

function mergeSets(
  allowedBotIds: readonly string[],
  entries: readonly (readonly [string, AgentWorkspaceSet | null])[]
): DeviceWorkspaceScope {
  const workspaceKeys = new Set<WorkspaceKey>()
  const repoIds = new Set<string>()
  const groupIds = new Set<string>()
  const botIdByWorkspaceKey = new Map<WorkspaceKey, string>()
  for (const [botId, set] of entries) {
    if (!set) {
      continue
    }
    for (const key of set.keys) {
      workspaceKeys.add(key)
      botIdByWorkspaceKey.set(key, botId)
    }
    for (const repoId of set.repoIds) {
      repoIds.add(repoId)
    }
    for (const groupId of set.groupIds) {
      groupIds.add(groupId)
    }
  }
  return {
    allowedBotIds: new Set(allowedBotIds),
    workspaceKeys,
    repoIds,
    groupIds,
    botIdByWorkspaceKey
  }
}

/** Collects the union of Home folders, spawned worker worktrees, repos, and project groups for allowed bots. */
export async function collectDeviceWorkspaceScope(
  runtime: Pick<OrcaRuntimeService, 'readAgentWorkspaceSet'>,
  allowedBotIds: readonly string[]
): Promise<DeviceWorkspaceScope> {
  if (allowedBotIds.length === 0) {
    return EMPTY_DEVICE_WORKSPACE_SCOPE
  }
  const entries = await Promise.all(
    allowedBotIds.map(async (botId) => [botId, await runtime.readAgentWorkspaceSet(botId)] as const)
  )
  return mergeSets(allowedBotIds, entries)
}

export function scopeHasWorkspace(
  scope: DeviceWorkspaceScope,
  id: string | null | undefined
): boolean {
  return id ? scope.workspaceKeys.has(workspaceKeyOfRow(id)) : false
}

/** Resolves which Bot owns `worktreeId` (either its Home folder or a worker workspace spawned by it). */
export function resolveNotificationOwnerBotId(
  runtime: DeviceVisibilityRuntime,
  worktreeId: string | undefined
): string | undefined {
  if (!worktreeId) {
    return undefined
  }
  const targetKey = workspaceKeyOfRow(worktreeId)
  const bots = runtime.bots?.list() ?? []
  for (const bot of bots) {
    if (folderWorkspaceKey(bot.folderWorkspaceId) === targetKey) {
      return bot.id
    }
  }
  const store = safeStore(runtime)
  if (!store) {
    return undefined
  }
  const owner = botOwnerOf(store, { workspaceId: targetKey })
  return owner?.kind === 'bot' ? owner.botId : undefined
}

function matchesNotificationTarget(
  botIds: readonly string[],
  worktreeIds: readonly string[] | undefined,
  ownerBotId: string | undefined,
  worktreeId: string | undefined
): boolean {
  if (ownerBotId && botIds.includes(ownerBotId)) {
    return true
  }
  if (!worktreeId || !worktreeIds || worktreeIds.length === 0) {
    return false
  }
  const targetKey = workspaceKeyOfRow(worktreeId)
  return worktreeIds.some((candidate) => workspaceKeyOfRow(candidate) === targetKey)
}

/** Evaluates both visibility restriction and per-device notification whitelist/blacklist for one event. */
export function allowsDeviceNotification(
  policy: DeviceAccessPolicy | undefined,
  event: { worktreeId?: string },
  runtime: DeviceVisibilityRuntime
): boolean {
  if (!policy) {
    return true
  }
  const ownerBotId = resolveNotificationOwnerBotId(runtime, event.worktreeId)
  if (policy.visibility?.mode === 'restricted') {
    if (!ownerBotId || !policy.visibility.allowedBotIds.includes(ownerBotId)) {
      return false
    }
  }
  const notif = policy.notifications
  if (!notif || notif.mode === 'all') {
    return true
  }
  const matched = matchesNotificationTarget(
    notif.botIds,
    notif.worktreeIds,
    ownerBotId,
    event.worktreeId
  )
  return notif.mode === 'include' ? matched : !matched
}

export function createDeviceNotificationAllowance(
  getPolicy: (deviceId: string) => DeviceAccessPolicy | undefined,
  runtime: DeviceVisibilityRuntime
): (deviceId: string, event: { worktreeId?: string }) => boolean {
  return (deviceId, event) => allowsDeviceNotification(getPolicy(deviceId), event, runtime)
}
