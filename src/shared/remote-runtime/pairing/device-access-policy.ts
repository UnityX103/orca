export type DeviceVisibilityPolicy =
  | { mode: 'all' }
  | { mode: 'restricted'; allowedBotIds: string[] }

export type DeviceNotificationPolicy =
  | { mode: 'all' }
  | { mode: 'include'; botIds: string[]; worktreeIds?: string[] }
  | { mode: 'exclude'; botIds: string[]; worktreeIds?: string[] }

export type DeviceAccessPolicy = {
  visibility?: DeviceVisibilityPolicy
  notifications?: DeviceNotificationPolicy
}

const MAX_POLICY_IDS = 512

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sanitizeIdList(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null
  }
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') {
      return null
    }
    const trimmed = item.trim()
    if (!trimmed || seen.has(trimmed)) {
      continue
    }
    seen.add(trimmed)
    result.push(trimmed)
    if (result.length >= MAX_POLICY_IDS) {
      break
    }
  }
  return result
}

function parseVisibilityPolicy(value: unknown): DeviceVisibilityPolicy | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  if (value.mode === 'all') {
    return undefined
  }
  if (value.mode === 'restricted') {
    const allowedBotIds = sanitizeIdList(value.allowedBotIds)
    return allowedBotIds ? { mode: 'restricted', allowedBotIds } : undefined
  }
  return undefined
}

function parseNotificationPolicy(value: unknown): DeviceNotificationPolicy | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  if (value.mode === 'all') {
    return undefined
  }
  if (value.mode === 'include' || value.mode === 'exclude') {
    const botIds = sanitizeIdList(value.botIds ?? [])
    const worktreeIds = value.worktreeIds === undefined ? [] : sanitizeIdList(value.worktreeIds)
    if (!botIds || !worktreeIds) {
      return undefined
    }
    return {
      mode: value.mode,
      botIds,
      ...(worktreeIds.length > 0 ? { worktreeIds } : {})
    }
  }
  return undefined
}

/** Sanitizes persisted or IPC device access policies; returns undefined when effectively default (all/all). */
export function parseDeviceAccessPolicy(value: unknown): DeviceAccessPolicy | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const visibility = parseVisibilityPolicy(value.visibility)
  const notifications = parseNotificationPolicy(value.notifications)
  if (!visibility && !notifications) {
    return undefined
  }
  return {
    ...(visibility ? { visibility } : {}),
    ...(notifications ? { notifications } : {})
  }
}

export function normalizeDeviceAccessPolicy(
  policy: DeviceAccessPolicy | null | undefined
): DeviceAccessPolicy | undefined {
  return parseDeviceAccessPolicy(policy)
}

export function isDeviceVisibilityRestricted(policy: DeviceAccessPolicy | undefined): boolean {
  return policy?.visibility?.mode === 'restricted'
}

export function hasDeviceNotificationFilter(policy: DeviceAccessPolicy | undefined): boolean {
  return policy?.notifications?.mode === 'include' || policy?.notifications?.mode === 'exclude'
}

export function hasDeviceAccessPolicy(policy: DeviceAccessPolicy | undefined): boolean {
  return isDeviceVisibilityRestricted(policy) || hasDeviceNotificationFilter(policy)
}

export type PolicyDeviceNode = {
  deviceId: string
  forkedFrom?: string
  parentDeviceId?: string
  accessPolicy?: DeviceAccessPolicy
}

/**
 * Resolves a device's effective policy, falling back through `forkedFrom` / `parentDeviceId`
 * so ephemeral web-client keys and forked mobile keys inherit their parent link's restriction.
 */
export function resolveEffectiveDeviceAccessPolicy(
  deviceId: string | undefined,
  devices: readonly PolicyDeviceNode[]
): DeviceAccessPolicy | undefined {
  if (!deviceId) {
    return undefined
  }
  const byId = new Map(devices.map((device) => [device.deviceId, device]))
  const visited = new Set<string>()
  let current = byId.get(deviceId)
  while (current && !visited.has(current.deviceId)) {
    visited.add(current.deviceId)
    if (current.accessPolicy) {
      return current.accessPolicy
    }
    const nextId = current.forkedFrom ?? current.parentDeviceId
    current = nextId ? byId.get(nextId) : undefined
  }
  return undefined
}

/** Collects `deviceId` and any forked/child rows inheriting its policy. */
export function collectAffectedPolicyDeviceIds(
  deviceId: string,
  devices: readonly PolicyDeviceNode[]
): Set<string> {
  const affected = new Set<string>([deviceId])
  let expanded = true
  while (expanded) {
    expanded = false
    for (const candidate of devices) {
      if (
        !affected.has(candidate.deviceId) &&
        ((candidate.forkedFrom !== undefined && affected.has(candidate.forkedFrom)) ||
          (candidate.parentDeviceId !== undefined && affected.has(candidate.parentDeviceId)))
      ) {
        affected.add(candidate.deviceId)
        expanded = true
      }
    }
  }
  return affected
}
