import {
  normalizeDeviceAccessPolicy,
  type DeviceAccessPolicy,
  type DeviceNotificationPolicy,
  type DeviceVisibilityPolicy
} from '../../../../../../shared/remote-runtime/pairing/device-access-policy'

export type DeviceVisibilityMode = 'all' | 'restricted'
export type DeviceNotificationMode = 'all' | 'include' | 'exclude'

function sameIdSet(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const left = [...new Set(a ?? [])].sort()
  const right = [...new Set(b ?? [])].sort()
  return left.length === right.length && left.every((value, idx) => value === right[idx])
}

function sameVisibility(
  desired: DeviceVisibilityPolicy,
  inherited: DeviceVisibilityPolicy | undefined
): boolean {
  const baseMode = inherited?.mode ?? 'all'
  if (desired.mode !== baseMode) {
    return false
  }
  return desired.mode === 'all'
    ? true
    : sameIdSet(
        desired.allowedBotIds,
        inherited?.mode === 'restricted' ? inherited.allowedBotIds : []
      )
}

function sameNotifications(
  desired: DeviceNotificationPolicy,
  inherited: DeviceNotificationPolicy | undefined
): boolean {
  const baseMode = inherited?.mode ?? 'all'
  if (desired.mode !== baseMode) {
    return false
  }
  if (desired.mode === 'all') {
    return true
  }
  return (
    inherited !== undefined &&
    inherited.mode !== 'all' &&
    sameIdSet(desired.botIds, inherited.botIds) &&
    sameIdSet(desired.worktreeIds, inherited.worktreeIds)
  )
}

export function buildDeviceAccessPolicyPayload(args: {
  visibilityMode: DeviceVisibilityMode
  allowedBotIds: string[]
  excludeRemoteHosts: boolean
  showNotificationSection: boolean
  notificationMode: DeviceNotificationMode
  notifBotIds: string[]
  notifWorktreeIds: string[]
  inheritedPolicy?: DeviceAccessPolicy
}): DeviceAccessPolicy | undefined {
  const desiredVisibility: DeviceVisibilityPolicy =
    args.visibilityMode === 'restricted'
      ? { mode: 'restricted', allowedBotIds: args.allowedBotIds }
      : { mode: 'all' }
  const desiredNotifications: DeviceNotificationPolicy =
    args.showNotificationSection && args.notificationMode !== 'all'
      ? {
          mode: args.notificationMode,
          botIds: args.notifBotIds,
          ...(args.visibilityMode === 'all' && args.notifWorktreeIds.length > 0
            ? { worktreeIds: args.notifWorktreeIds }
            : {})
        }
      : { mode: 'all' }

  if (args.inheritedPolicy) {
    const inheritedExclude = args.inheritedPolicy.excludeRemoteHosts === true
    const patch: DeviceAccessPolicy = {
      ...(!sameVisibility(desiredVisibility, args.inheritedPolicy.visibility)
        ? { visibility: desiredVisibility }
        : {}),
      ...(args.showNotificationSection &&
      !sameNotifications(desiredNotifications, args.inheritedPolicy.notifications)
        ? { notifications: desiredNotifications }
        : {}),
      ...(args.excludeRemoteHosts !== inheritedExclude
        ? { excludeRemoteHosts: args.excludeRemoteHosts }
        : {})
    }
    return normalizeDeviceAccessPolicy(patch, { preserveExplicitDefaults: true })
  }

  return normalizeDeviceAccessPolicy({
    ...(desiredVisibility.mode === 'restricted' ? { visibility: desiredVisibility } : {}),
    ...(desiredNotifications.mode !== 'all' ? { notifications: desiredNotifications } : {}),
    ...(args.excludeRemoteHosts ? { excludeRemoteHosts: true } : {})
  })
}

export async function saveDeviceAccessPolicy(args: {
  api: NonNullable<typeof window.api.mobile.setDeviceAccessPolicy>
  deviceId: string
  visibilityMode: DeviceVisibilityMode
  allowedBotIds: string[]
  excludeRemoteHosts: boolean
  showNotificationSection: boolean
  notificationMode: DeviceNotificationMode
  notifBotIds: string[]
  notifWorktreeIds: string[]
  inheritedPolicy?: DeviceAccessPolicy
  onSavingChange: (saving: boolean) => void
}): Promise<
  | { readonly ok: true; readonly policy: DeviceAccessPolicy | undefined }
  | { readonly ok: false; readonly reason: 'unavailable' | 'error' }
> {
  args.onSavingChange(true)
  try {
    const nextPolicy = buildDeviceAccessPolicyPayload(args)
    const { updated } = await args.api({
      deviceId: args.deviceId,
      accessPolicy: nextPolicy ?? null
    })
    if (!updated) {
      return { ok: false, reason: 'unavailable' }
    }
    return { ok: true, policy: nextPolicy }
  } catch {
    return { ok: false, reason: 'error' }
  } finally {
    args.onSavingChange(false)
  }
}

export async function resetDeviceAccessPolicyOverride(args: {
  api: NonNullable<typeof window.api.mobile.setDeviceAccessPolicy>
  deviceId: string
  onSavingChange: (saving: boolean) => void
}): Promise<
  { readonly ok: true } | { readonly ok: false; readonly reason: 'unavailable' | 'error' }
> {
  args.onSavingChange(true)
  try {
    const { updated } = await args.api({
      deviceId: args.deviceId,
      accessPolicy: null
    })
    return updated ? { ok: true } : { ok: false, reason: 'unavailable' }
  } catch {
    return { ok: false, reason: 'error' }
  } finally {
    args.onSavingChange(false)
  }
}
