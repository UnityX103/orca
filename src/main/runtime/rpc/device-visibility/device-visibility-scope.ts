import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { DeviceAccessPolicy } from '../../../../shared/remote-runtime/pairing/device-access-policy'
import {
  folderWorkspaceKey,
  workspaceKeyOfRow,
  type WorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'
import { botOwnerOf } from '../../../bots/workspaces/bot-workspace-place'
import type { RuntimeBotsPart } from '../../agent-session/runtime-bots-part'
import type { RuntimeHostPart } from '../../construction/runtime-host-part'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { WorkspaceLookupsPart } from '../../workspaces/catalog/workspace-lookups-part'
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

export type DeviceVisibilityRuntime = {
  parts?: {
    bots?: Pick<RuntimeBotsPart, 'records'>
    catalog?: Pick<WorkspaceLookupsPart, 'readAgentWorkspaceSet'>
    host?: Pick<RuntimeHostPart, 'requireStore'>
  }
  bots?: Pick<RuntimeBotsPart['records'], 'list'>
  readAgentWorkspaceSet?: WorkspaceLookupsPart['readAgentWorkspaceSet']
  requireStore?: () => RuntimeStore
}

export function runtimeStoreOf(runtime: DeviceVisibilityRuntime): RuntimeStore | null {
  try {
    return runtime.parts?.host?.requireStore?.() ?? runtime.requireStore?.() ?? null
  } catch {
    return null
  }
}

function runtimeBotsList(runtime: DeviceVisibilityRuntime) {
  return runtime.parts?.bots?.records?.list() ?? runtime.bots?.list() ?? []
}

function readAgentWorkspaceSetOf(
  runtime: Pick<DeviceVisibilityRuntime, 'parts' | 'readAgentWorkspaceSet'>,
  botId: string
): Promise<AgentWorkspaceSet | null> {
  if (runtime.parts?.catalog?.readAgentWorkspaceSet) {
    return runtime.parts.catalog.readAgentWorkspaceSet(botId)
  }
  return runtime.readAgentWorkspaceSet?.(botId) ?? Promise.resolve(null)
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
  runtime: Pick<DeviceVisibilityRuntime, 'parts' | 'readAgentWorkspaceSet'>,
  allowedBotIds: readonly string[]
): Promise<DeviceWorkspaceScope> {
  if (allowedBotIds.length === 0) {
    return EMPTY_DEVICE_WORKSPACE_SCOPE
  }
  const entries = await Promise.all(
    allowedBotIds.map(
      async (botId) => [botId, await readAgentWorkspaceSetOf(runtime, botId)] as const
    )
  )
  return mergeSets(allowedBotIds, entries)
}

export function scopeHasWorkspace(
  scope: DeviceWorkspaceScope,
  id: string | null | undefined
): boolean {
  if (!id) {
    return false
  }
  const unprefixed = id.startsWith('id:') ? id.slice(3) : id
  const qualifiedHost = getExecutionHostIdFromWorktreeHostIdentity(unprefixed)
  if (qualifiedHost && qualifiedHost !== LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  const bare = isWorktreeHostIdentity(unprefixed)
    ? getWorktreeIdFromHostIdentity(unprefixed)
    : unprefixed
  return scope.workspaceKeys.has(workspaceKeyOfRow(bare))
}

export function scopeHasRepoKey(
  scope: DeviceWorkspaceScope,
  key: string | null | undefined
): boolean {
  if (!key) {
    return false
  }
  const sep = key.indexOf('|')
  if (sep > 0) {
    const hostId = key.slice(0, sep)
    if (hostId !== LOCAL_EXECUTION_HOST_ID) {
      return false
    }
    return scope.repoIds.has(key.slice(sep + 1))
  }
  return scope.repoIds.has(key)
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
  const bots = runtimeBotsList(runtime)
  for (const bot of bots) {
    if (folderWorkspaceKey(bot.folderWorkspaceId) === targetKey) {
      return bot.id
    }
  }
  const store = runtimeStoreOf(runtime)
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
  if (
    policy.visibility?.mode === 'restricted' &&
    (!ownerBotId || !policy.visibility.allowedBotIds.includes(ownerBotId))
  ) {
    return false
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
