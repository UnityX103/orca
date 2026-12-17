import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { PairedMobileDevice } from '../../../mobile/paired-mobile-devices'
import { DeviceAccessPolicyDialog } from './DeviceAccessPolicyDialog'
import { MobilePairedDevicesSection } from './MobilePairedDevicesSection'

const SAMPLE_BOTS = [
  { id: 'bot-ops', name: 'Release Ops', folderWorkspaceId: 'folder-ops' },
  { id: 'bot-qa', name: 'QA Runner', folderWorkspaceId: 'folder-qa' },
  { id: 'bot-docs', name: 'Docs Helper', folderWorkspaceId: 'folder-docs' }
] as const

const PAIRED_AT = Date.UTC(2026, 11, 15, 9, 30)

const enablePolicyApi = (): void => {
  window.api.mobile.setDeviceAccessPolicy = async () => ({ updated: true })
}

const scrollDialogToBottom = async (): Promise<void> => {
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  const body = document.querySelector<HTMLElement>('[role="dialog"] .overflow-y-auto')
  if (body) {
    body.scrollTop = body.scrollHeight
  }
}

export const dialogDefault = defineFixture({
  width: 640,
  setup: enablePolicyApi,
  render: () => (
    <DeviceAccessPolicyDialog
      open
      deviceId="phone-1"
      deviceName="iPhone 16 Pro"
      initialBots={SAMPLE_BOTS}
      onOpenChange={() => {}}
    />
  )
})

export const dialogExcludeRemoteHosts = defineFixture({
  width: 640,
  setup: enablePolicyApi,
  render: () => (
    <DeviceAccessPolicyDialog
      open
      deviceId="phone-2"
      deviceName="iPhone 16 Pro"
      initialPolicy={{ excludeRemoteHosts: true }}
      effectivePolicy={{ excludeRemoteHosts: true }}
      initialBots={SAMPLE_BOTS}
      onOpenChange={() => {}}
    />
  )
})

export const dialogCombined = defineFixture({
  width: 640,
  setup: enablePolicyApi,
  render: () => (
    <DeviceAccessPolicyDialog
      open
      deviceId="phone-3"
      deviceName="iPad Mini"
      initialPolicy={{
        visibility: { mode: 'restricted', allowedBotIds: ['bot-ops', 'bot-qa'] },
        excludeRemoteHosts: true,
        notifications: { mode: 'include', botIds: ['bot-ops'] }
      }}
      effectivePolicy={{
        visibility: { mode: 'restricted', allowedBotIds: ['bot-ops', 'bot-qa'] },
        excludeRemoteHosts: true,
        notifications: { mode: 'include', botIds: ['bot-ops'] }
      }}
      initialBots={SAMPLE_BOTS}
      onOpenChange={() => {}}
    />
  )
})

export const dialogInheritedChild = defineFixture({
  width: 640,
  setup: enablePolicyApi,
  render: () => (
    <DeviceAccessPolicyDialog
      open
      deviceId="phone-child"
      deviceName="iPhone (Forked)"
      initialPolicy={{ excludeRemoteHosts: false }}
      inheritedPolicy={{
        visibility: { mode: 'restricted', allowedBotIds: ['bot-ops'] },
        excludeRemoteHosts: true,
        notifications: { mode: 'include', botIds: ['bot-ops'] }
      }}
      effectivePolicy={{
        visibility: { mode: 'restricted', allowedBotIds: ['bot-ops'] },
        notifications: { mode: 'include', botIds: ['bot-ops'] }
      }}
      initialBots={SAMPLE_BOTS}
      onOpenChange={() => {}}
    />
  )
})

export const dialogCombinedBottom = defineFixture({
  width: 640,
  setup: enablePolicyApi,
  interact: scrollDialogToBottom,
  render: () => (
    <DeviceAccessPolicyDialog
      open
      deviceId="phone-3"
      deviceName="iPad Mini"
      initialPolicy={{
        visibility: { mode: 'restricted', allowedBotIds: ['bot-ops', 'bot-qa'] },
        excludeRemoteHosts: true,
        notifications: { mode: 'include', botIds: ['bot-ops'] }
      }}
      effectivePolicy={{
        visibility: { mode: 'restricted', allowedBotIds: ['bot-ops', 'bot-qa'] },
        excludeRemoteHosts: true,
        notifications: { mode: 'include', botIds: ['bot-ops'] }
      }}
      initialBots={SAMPLE_BOTS}
      onOpenChange={() => {}}
    />
  )
})

export const dialogInheritedChildBottom = defineFixture({
  width: 640,
  setup: enablePolicyApi,
  interact: scrollDialogToBottom,
  render: () => (
    <DeviceAccessPolicyDialog
      open
      deviceId="phone-child"
      deviceName="iPhone (Forked)"
      initialPolicy={{ excludeRemoteHosts: false }}
      inheritedPolicy={{
        visibility: { mode: 'restricted', allowedBotIds: ['bot-ops'] },
        excludeRemoteHosts: true,
        notifications: { mode: 'include', botIds: ['bot-ops'] }
      }}
      effectivePolicy={{
        visibility: { mode: 'restricted', allowedBotIds: ['bot-ops'] },
        notifications: { mode: 'include', botIds: ['bot-ops'] }
      }}
      initialBots={SAMPLE_BOTS}
      onOpenChange={() => {}}
    />
  )
})

const SAMPLE_PAIRED_DEVICES: readonly PairedMobileDevice[] = [
  {
    deviceId: 'dev-exclude',
    name: 'iPhone 16 Pro',
    pairedAt: PAIRED_AT,
    lastSeenAt: PAIRED_AT + 3_600_000,
    keyFingerprint: 'A1B2 C3D4 E5F6 7890',
    accessPolicy: { excludeRemoteHosts: true },
    effectiveAccessPolicy: { excludeRemoteHosts: true }
  },
  {
    deviceId: 'dev-inherited',
    name: 'iPhone Work (Inherited)',
    pairedAt: PAIRED_AT - 86_400_000,
    lastSeenAt: PAIRED_AT + 1_800_000,
    keyFingerprint: '1122 3344 5566 7788',
    inheritedAccessPolicy: { excludeRemoteHosts: true },
    effectiveAccessPolicy: { excludeRemoteHosts: true }
  },
  {
    deviceId: 'dev-combined',
    name: 'iPad Mini',
    pairedAt: PAIRED_AT - 172_800_000,
    lastSeenAt: PAIRED_AT + 900_000,
    keyFingerprint: '99AA BBCC DDEE FF00',
    accessPolicy: {
      excludeRemoteHosts: true,
      visibility: { mode: 'restricted', allowedBotIds: ['bot-ops', 'bot-qa'] },
      notifications: { mode: 'exclude', botIds: ['bot-docs'] }
    },
    effectiveAccessPolicy: {
      excludeRemoteHosts: true,
      visibility: { mode: 'restricted', allowedBotIds: ['bot-ops', 'bot-qa'] },
      notifications: { mode: 'exclude', botIds: ['bot-docs'] }
    }
  },
  {
    deviceId: 'dev-default',
    name: 'Pixel 9',
    pairedAt: PAIRED_AT - 259_200_000,
    lastSeenAt: PAIRED_AT + 600_000,
    keyFingerprint: 'CAFE BABE DEAD BEEF'
  }
]

export const pairedDeviceRowsBadges = defineFixture({
  width: 560,
  setup: enablePolicyApi,
  render: () => (
    <MobilePairedDevicesSection
      devices={SAMPLE_PAIRED_DEVICES}
      hasQrCode={false}
      onRevokeDevice={() => {}}
    />
  )
})
