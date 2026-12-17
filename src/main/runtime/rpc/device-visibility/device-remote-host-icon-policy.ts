import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { repoIconId } from '../../sidebar-inputs/repo-icons/repo-icon-data-urls'
import type { RemoteHostAdmissionRuntime } from './device-remote-host-admission'
import {
  isRecordRow,
  nonEmptyText,
  splitHostQualifiedRepoKey,
  type ExcludedStoreIndex
} from './device-remote-host-index'
import {
  isHostQualifiedRepoKeyExcluded,
  type SyncHostExclusionCheck
} from './device-remote-host-sidebar-filter'

type Row = Record<string, unknown>

export function remapDeferredCatalogIcons(
  result: Row,
  oldToNewIndex: ReadonlyMap<number, number>
): Row {
  if (!Array.isArray(result.deferredIcons)) {
    return result
  }
  const remapped = result.deferredIcons
    .map((entry): Row | null => {
      if (!isRecordRow(entry) || typeof entry.index !== 'number') {
        return null
      }
      const nextIndex = oldToNewIndex.get(entry.index)
      return nextIndex === undefined ? null : { ...entry, index: nextIndex }
    })
    .filter((entry): entry is Row => entry !== null)
  const { deferredIcons: _dropped, ...rest } = result
  return remapped.length > 0 ? { ...rest, deferredIcons: remapped } : rest
}

export function collectAllowedRepoIconIds(
  runtime: RemoteHostAdmissionRuntime,
  index: ExcludedStoreIndex,
  isExcludedHost: SyncHostExclusionCheck,
  allowedRepoIds?: ReadonlySet<string>
): Set<string> {
  const allowed = new Set<string>()
  for (const [key, iconId] of Object.entries(runtime.repoIconDataUrls?.idsByRepo?.() ?? {})) {
    if (
      typeof iconId !== 'string' ||
      !iconId ||
      isHostQualifiedRepoKeyExcluded(key, index, isExcludedHost)
    ) {
      continue
    }
    const { hostId, repoId } = splitHostQualifiedRepoKey(key)
    if (
      !allowedRepoIds ||
      ((!hostId || hostId === LOCAL_EXECUTION_HOST_ID) && allowedRepoIds.has(repoId))
    ) {
      allowed.add(iconId)
    }
  }
  for (const repo of index.repos) {
    const hostId = getRepoExecutionHostId(repo)
    if (isExcludedHost(hostId)) {
      continue
    }
    if (allowedRepoIds && (hostId !== LOCAL_EXECUTION_HOST_ID || !allowedRepoIds.has(repo.id))) {
      continue
    }
    const id = repoIconId(repo.repoIcon)
    if (id) {
      allowed.add(id)
    }
  }
  return allowed
}

export function filterRepoIconsReplyArray(result: Row, allowedIconIds: ReadonlySet<string>): Row {
  if (!Array.isArray(result.icons)) {
    return result
  }
  return {
    ...result,
    icons: result.icons.map((entry) =>
      isRecordRow(entry) && !allowedIconIds.has(nonEmptyText(entry.id) ?? '')
        ? { ...entry, dataUrl: null }
        : entry
    )
  }
}
