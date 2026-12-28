import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  deviceAccessPolicyFingerprint,
  isDeviceExcludingRemoteHosts,
  isDeviceVisibilityRestricted,
  type DeviceAccessPolicy
} from '../../../../shared/remote-runtime/pairing/device-access-policy'
import type { SidebarInputsChangedEvent } from '../../../../shared/sidebar-list/feed/sidebar-inputs-feed-contract'
import { getExecutionHostIdFromWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import {
  getWslHostService,
  onWslHostStatusesChanged
} from '../../../wsl/host-lifecycle/wsl-host-service-instance'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  isExcludedConnectionId,
  isRecordRow,
  nonEmptyText
} from '../../rpc/device-visibility/device-remote-host-index'
import { buildSyncExcludedStoreIndex } from '../../rpc/device-visibility/device-remote-host-store-index'
import { createSyncHostExclusionCheck } from '../../rpc/device-visibility/device-remote-host-sidebar-filter'
import { filterSidebarDomainEntityMapForRemoteHosts } from '../../rpc/device-visibility/device-remote-host-catalog-filter'
import type { OwnWslEnvironmentListLookup } from '../../rpc/device-visibility/device-remote-host-stream-filter'
import {
  collectDeviceWorkspaceScope,
  EMPTY_DEVICE_WORKSPACE_SCOPE,
  scopeHasRepoKey,
  scopeHasWorkspace,
  type DeviceVisibilityRuntime,
  type DeviceWorkspaceScope
} from '../../rpc/device-visibility/device-visibility-scope'
import {
  sidebarInputsFeedDomains,
  type SidebarInputsFeedSources
} from '../sidebar-inputs-feed-domains'
import { SidebarInputsFeed, type SidebarInputsFeedDomain } from './sidebar-inputs-feed'

export type SidebarInputsFeedPoolLookups = {
  listOwnWslEnvironmentIds?: OwnWslEnvironmentListLookup
}

function rowBelongsToRemoteHost(key: string, value: unknown): boolean {
  const keyHost = getExecutionHostIdFromWorktreeHostIdentity(key)
  if (keyHost && keyHost !== LOCAL_EXECUTION_HOST_ID) {
    return true
  }
  if (!isRecordRow(value)) {
    return false
  }
  const hostId = nonEmptyText(value.executionHostId) ?? nonEmptyText(value.hostId)
  if (hostId && hostId !== LOCAL_EXECUTION_HOST_ID) {
    return true
  }
  return isExcludedConnectionId(nonEmptyText(value.connectionId))
}

function filterEntitiesForRestrictedScope(
  domainName: string,
  entities: Record<string, unknown>,
  scope: DeviceWorkspaceScope
): Record<string, unknown> {
  if (domainName === 'pairedServerRows' || domainName === 'pairedServerHosts') {
    return {}
  }
  if (domainName === 'repoIcons') {
    return Object.fromEntries(
      Object.entries(entities).filter(([key]) => scopeHasRepoKey(scope, key))
    )
  }
  if (
    domainName === 'workspaces' ||
    domainName === 'activity' ||
    domainName === 'review' ||
    domainName === 'detected' ||
    domainName === 'liveContent' ||
    domainName === 'inProgress' ||
    domainName === 'creations'
  ) {
    return Object.fromEntries(
      Object.entries(entities).filter(([key, value]) => {
        if (rowBelongsToRemoteHost(key, value)) {
          return false
        }
        if (scopeHasWorkspace(scope, key)) {
          return true
        }
        if (!isRecordRow(value)) {
          return false
        }
        const wt = nonEmptyText(value.worktreeId) ?? nonEmptyText(value.workspaceKey)
        if (wt) {
          return scopeHasWorkspace(scope, wt)
        }
        if (domainName === 'creations') {
          const repoId = nonEmptyText(value.repoId)
          return !!repoId && scope.repoIds.has(repoId)
        }
        return false
      })
    )
  }
  return entities
}

export function createRuntimeSidebarInputsFeedPool(
  sources: () => SidebarInputsFeedSources,
  emit: (event: SidebarInputsChangedEvent) => void,
  store: () => RuntimeStore | null,
  visibilityRuntime?: DeviceVisibilityRuntime
): SidebarInputsFeedPool {
  return new SidebarInputsFeedPool(
    () => sidebarInputsFeedDomains(sources()),
    emit,
    store,
    visibilityRuntime ? () => visibilityRuntime : undefined
  )
}

export class SidebarInputsFeedPool {
  readonly defaultFeed: SidebarInputsFeed
  private readonly buckets = new Map<string, SidebarInputsFeed>()

  constructor(
    private readonly domains: () => readonly SidebarInputsFeedDomain[],
    private readonly emit: (event: SidebarInputsChangedEvent) => void,
    private readonly store: () => RuntimeStore | null,
    private readonly visibilityRuntime?: () => DeviceVisibilityRuntime
  ) {
    this.defaultFeed = new SidebarInputsFeed(domains, emit)
  }

  hasSubscribers(): boolean {
    if (this.defaultFeed.subscribed) {
      return true
    }
    for (const feed of this.buckets.values()) {
      if (feed.subscribed) {
        return true
      }
    }
    return false
  }

  forPolicy(
    policy: DeviceAccessPolicy | undefined,
    lookups?: SidebarInputsFeedPoolLookups
  ): { feed: SidebarInputsFeed; release: (subscriberId: string) => void } {
    const fingerprint = deviceAccessPolicyFingerprint(policy)
    if (fingerprint === 'default' || !policy) {
      return {
        feed: this.defaultFeed,
        release: (subscriberId) => this.defaultFeed.release(subscriberId)
      }
    }
    let bucket = this.buckets.get(fingerprint)
    if (!bucket) {
      bucket = this.createFilteredFeed(policy, lookups)
      this.buckets.set(fingerprint, bucket)
    }
    const feed = bucket
    return {
      feed,
      release: (subscriberId) => {
        feed.release(subscriberId)
        if (!feed.subscribed && this.buckets.get(fingerprint) === feed) {
          this.buckets.delete(fingerprint)
        }
      }
    }
  }

  private createFilteredFeed(
    policy: DeviceAccessPolicy,
    lookups?: SidebarInputsFeedPoolLookups
  ): SidebarInputsFeed {
    const excludeRemote = isDeviceExcludingRemoteHosts(policy)
    const restricted = isDeviceVisibilityRestricted(policy)
    const ownWslIds = new Set<string>()
    let scope: DeviceWorkspaceScope = EMPTY_DEVICE_WORKSPACE_SCOPE
    let primed: Promise<void> | null = null

    const refreshOwnWsl = async (): Promise<void> => {
      const fromLookup = await (lookups?.listOwnWslEnvironmentIds?.().catch(() => []) ??
        Promise.resolve([]))
      ownWslIds.clear()
      for (const id of fromLookup) {
        ownWslIds.add(id)
      }
      for (const status of getWslHostService()?.getStatuses() ?? []) {
        if (status.environmentId) {
          ownWslIds.add(status.environmentId)
        }
      }
    }

    const refreshScope = async (): Promise<void> => {
      if (restricted && policy.visibility?.mode === 'restricted' && this.visibilityRuntime) {
        scope = await collectDeviceWorkspaceScope(
          this.visibilityRuntime(),
          policy.visibility.allowedBotIds
        )
      }
    }

    const ensurePrimed = (): Promise<void> => {
      primed ??= Promise.all([
        excludeRemote ? refreshOwnWsl() : Promise.resolve(),
        restricted ? refreshScope() : Promise.resolve()
      ]).then(() => undefined)
      return primed
    }

    return new SidebarInputsFeed(
      () =>
        this.domains().map((domain): SidebarInputsFeedDomain => ({
          ...domain,
          ready: async () => {
            await ensurePrimed()
            await domain.ready?.()
          },
          read: () => {
            const raw = domain.read()
            if (!raw) {
              return null
            }
            let current: Record<string, unknown> = raw
            if (excludeRemote) {
              const isExcludedHost = createSyncHostExclusionCheck(ownWslIds)
              const index = buildSyncExcludedStoreIndex(this.store(), isExcludedHost)
              current = filterSidebarDomainEntityMapForRemoteHosts(
                domain.name,
                current,
                index,
                isExcludedHost
              )
            }
            if (restricted) {
              current = filterEntitiesForRestrictedScope(domain.name, current, scope)
            }
            return current
          },
          watch: (changed) => {
            const detachDomain = domain.watch((event) => {
              if (restricted) {
                void refreshScope().then(() => changed(event))
              } else {
                changed(event)
              }
            })
            const detachWsl = excludeRemote
              ? onWslHostStatusesChanged(() => {
                  void refreshOwnWsl().then(() => changed())
                })
              : null
            return () => {
              detachDomain()
              detachWsl?.()
            }
          }
        })),
      this.emit
    )
  }
}
