import {
  normalizeDeviceAccessPolicy,
  type DeviceAccessPolicy
} from '../../../../../../shared/remote-runtime/pairing/device-access-policy'

export type DeviceVisibilityMode = 'all' | 'restricted'
export type DeviceNotificationMode = 'all' | 'include' | 'exclude'

export async function saveDeviceAccessPolicy(args: {
  api: NonNullable<typeof window.api.mobile.setDeviceAccessPolicy>
  deviceId: string
  visibilityMode: DeviceVisibilityMode
  allowedBotIds: string[]
  showNotificationSection: boolean
  notificationMode: DeviceNotificationMode
  notifBotIds: string[]
  notifWorktreeIds: string[]
  onSavingChange: (saving: boolean) => void
}): Promise<
  | { readonly ok: true; readonly policy: DeviceAccessPolicy | undefined }
  | { readonly ok: false; readonly reason: 'unavailable' | 'error' }
> {
  args.onSavingChange(true)
  try {
    const nextPolicy = normalizeDeviceAccessPolicy({
      ...(args.visibilityMode === 'restricted'
        ? { visibility: { mode: 'restricted', allowedBotIds: args.allowedBotIds } }
        : {}),
      ...(args.showNotificationSection && args.notificationMode !== 'all'
        ? {
            notifications: {
              mode: args.notificationMode,
              botIds: args.notifBotIds,
              ...(args.visibilityMode === 'all' && args.notifWorktreeIds.length > 0
                ? { worktreeIds: args.notifWorktreeIds }
                : {})
            }
          }
        : {})
    })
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
