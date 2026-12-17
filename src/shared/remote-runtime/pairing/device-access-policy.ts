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
  excludeRemoteHosts?: boolean
}

export type ParseDeviceAccessPolicyOptions = {
  preserveExplicitDefaults?: boolean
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

function parseVisibilityPolicy(
  value: unknown,
  preserveExplicitDefaults: boolean
): DeviceVisibilityPolicy | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  if (value.mode === 'all') {
    return preserveExplicitDefaults ? { mode: 'all' } : undefined
  }
  if (value.mode === 'restricted') {
    const allowedBotIds = sanitizeIdList(value.allowedBotIds)
    return allowedBotIds ? { mode: 'restricted', allowedBotIds } : undefined
  }
  return undefined
}

function parseNotificationPolicy(
  value: unknown,
  preserveExplicitDefaults: boolean
): DeviceNotificationPolicy | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  if (value.mode === 'all') {
    return preserveExplicitDefaults ? { mode: 'all' } : undefined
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

function parseExcludeRemoteHosts(
  value: unknown,
  preserveExplicitDefaults: boolean
): boolean | undefined {
  if (value === true) {
    return true
  }
  if (value === false) {
    return preserveExplicitDefaults ? false : undefined
  }
  return undefined
}

/** Sanitizes persisted or IPC device access policies; returns undefined when effectively default. */
export function parseDeviceAccessPolicy(
  value: unknown,
  options?: ParseDeviceAccessPolicyOptions
): DeviceAccessPolicy | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const preserveExplicitDefaults = options?.preserveExplicitDefaults === true
  const visibility = parseVisibilityPolicy(value.visibility, preserveExplicitDefaults)
  const notifications = parseNotificationPolicy(value.notifications, preserveExplicitDefaults)
  const excludeRemoteHosts = parseExcludeRemoteHosts(
    value.excludeRemoteHosts,
    preserveExplicitDefaults
  )
  if (!visibility && !notifications && excludeRemoteHosts === undefined) {
    return undefined
  }
  return {
    ...(visibility ? { visibility } : {}),
    ...(notifications ? { notifications } : {}),
    ...(excludeRemoteHosts !== undefined ? { excludeRemoteHosts } : {})
  }
}

export function normalizeDeviceAccessPolicy(
  policy: DeviceAccessPolicy | null | undefined,
  options?: ParseDeviceAccessPolicyOptions
): DeviceAccessPolicy | undefined {
  return parseDeviceAccessPolicy(policy, options)
}

export function isDeviceVisibilityRestricted(policy: DeviceAccessPolicy | undefined): boolean {
  return policy?.visibility?.mode === 'restricted'
}

export function hasDeviceNotificationFilter(policy: DeviceAccessPolicy | undefined): boolean {
  return policy?.notifications?.mode === 'include' || policy?.notifications?.mode === 'exclude'
}

export function isDeviceExcludingRemoteHosts(policy: DeviceAccessPolicy | undefined): boolean {
  return policy?.excludeRemoteHosts === true
}

export function hasDeviceAccessPolicy(policy: DeviceAccessPolicy | undefined): boolean {
  return (
    isDeviceVisibilityRestricted(policy) ||
    hasDeviceNotificationFilter(policy) ||
    isDeviceExcludingRemoteHosts(policy)
  )
}

export function deviceAccessPolicyFingerprint(policy: DeviceAccessPolicy | undefined): string {
  const normalized = parseDeviceAccessPolicy(policy)
  if (!normalized) {
    return 'default'
  }
  const canonical: Record<string, unknown> = {}
  if (normalized.visibility?.mode === 'restricted') {
    canonical.visibility = {
      mode: 'restricted',
      allowedBotIds: [...normalized.visibility.allowedBotIds].sort()
    }
  }
  if (normalized.notifications && normalized.notifications.mode !== 'all') {
    canonical.notifications = {
      mode: normalized.notifications.mode,
      botIds: [...normalized.notifications.botIds].sort(),
      ...(normalized.notifications.worktreeIds && normalized.notifications.worktreeIds.length > 0
        ? { worktreeIds: [...normalized.notifications.worktreeIds].sort() }
        : {})
    }
  }
  if (normalized.excludeRemoteHosts === true) {
    canonical.excludeRemoteHosts = true
  }
  return JSON.stringify(canonical)
}

export type PolicyDeviceNode = {
  deviceId: string
  forkedFrom?: string
  parentDeviceId?: string
  accessPolicy?: DeviceAccessPolicy
}

function resolveMergedPolicyChain(
  startDevice: PolicyDeviceNode | undefined,
  byId: ReadonlyMap<string, PolicyDeviceNode>,
  visited: Set<string>
): DeviceAccessPolicy | undefined {
  let visibility: DeviceVisibilityPolicy | undefined
  let notifications: DeviceNotificationPolicy | undefined
  let excludeRemoteHosts: boolean | undefined
  let current = startDevice
  while (current && !visited.has(current.deviceId)) {
    visited.add(current.deviceId)
    const own = current.accessPolicy
    if (own) {
      if (visibility === undefined && own.visibility !== undefined) {
        visibility = own.visibility
      }
      if (notifications === undefined && own.notifications !== undefined) {
        notifications = own.notifications
      }
      if (excludeRemoteHosts === undefined && own.excludeRemoteHosts !== undefined) {
        excludeRemoteHosts = own.excludeRemoteHosts
      }
      if (
        visibility !== undefined &&
        notifications !== undefined &&
        excludeRemoteHosts !== undefined
      ) {
        break
      }
    }
    const nextId = current.forkedFrom ?? current.parentDeviceId
    current = nextId ? byId.get(nextId) : undefined
  }
  return parseDeviceAccessPolicy({
    ...(visibility !== undefined ? { visibility } : {}),
    ...(notifications !== undefined ? { notifications } : {}),
    ...(excludeRemoteHosts !== undefined ? { excludeRemoteHosts } : {})
  })
}

/**
 * Resolves a device's inherited policy from its parent chain (`forkedFrom` / `parentDeviceId`),
 * excluding the device's own overrides.
 */
export function resolveInheritedDeviceAccessPolicy(
  deviceId: string | undefined,
  devices: readonly PolicyDeviceNode[]
): DeviceAccessPolicy | undefined {
  if (!deviceId) {
    return undefined
  }
  const byId = new Map(devices.map((device) => [device.deviceId, device]))
  const current = byId.get(deviceId)
  const parentId = current?.forkedFrom ?? current?.parentDeviceId
  if (!parentId) {
    return undefined
  }
  return resolveMergedPolicyChain(byId.get(parentId), byId, new Set([deviceId]))
}

/**
 * Resolves a device's effective policy by merging each field along `forkedFrom` / `parentDeviceId`,
 * so child overrides on one field never mask unrelated parent restrictions.
 */
export function resolveEffectiveDeviceAccessPolicy(
  deviceId: string | undefined,
  devices: readonly PolicyDeviceNode[]
): DeviceAccessPolicy | undefined {
  if (!deviceId) {
    return undefined
  }
  const byId = new Map(devices.map((device) => [device.deviceId, device]))
  return resolveMergedPolicyChain(byId.get(deviceId), byId, new Set())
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
