import {
  forbiddenRemoteHostError,
  isRecordRow,
  isRepoIdExcludedWithHost,
  nonEmptyText,
  type ExcludedStoreIndex
} from './device-remote-host-index'
import {
  automationOwnerPreconditionOf,
  showAutomationOf,
  type RemoteHostAdmissionRuntime
} from './device-remote-host-admission'
import type { SyncHostExclusionCheck } from './device-remote-host-sidebar-filter'
import {
  filterBotGroupRemoteMembers,
  isExcludedAutomationRecord,
  isExcludedPolicyRow,
  isExcludedRunContext,
  remapDeferredCatalogIcons
} from './device-remote-host-sync-rules'

type Row = Record<string, unknown>

function filterAutomationWaitsField(waits: unknown, keptIds: ReadonlySet<string>): unknown {
  if (Array.isArray(waits)) {
    return waits.filter((entry) => {
      if (typeof entry === 'string') {
        return keptIds.has(entry)
      }
      if (!isRecordRow(entry)) {
        return false
      }
      const id = nonEmptyText(entry.automationId) ?? nonEmptyText(entry.id)
      return !!id && keptIds.has(id)
    })
  }
  if (isRecordRow(waits)) {
    return Object.fromEntries(Object.entries(waits).filter(([id]) => keptIds.has(id)))
  }
  return waits
}

export function filterAutomationListResult(
  result: Row,
  originalParams: unknown,
  index: ExcludedStoreIndex,
  isExcludedHost: SyncHostExclusionCheck
): unknown {
  if (!Array.isArray(result.automations)) {
    return result
  }
  const selector =
    isRecordRow(originalParams) && isRecordRow(originalParams.selector)
      ? originalParams.selector
      : null
  if (selector?.kind === 'ssh') {
    return {
      ...result,
      automations: [],
      ...(Array.isArray(result.items) ? { items: [] } : {}),
      ...(Array.isArray(result.firedWaits) ? { firedWaits: [] } : {}),
      ...('waits' in result ? { waits: Array.isArray(result.waits) ? [] : {} } : {})
    }
  }
  const sshItemIds = new Set<string>()
  if (Array.isArray(result.items)) {
    for (const item of result.items) {
      if (isRecordRow(item) && isRecordRow(item.selector) && item.selector.kind === 'ssh') {
        const id = nonEmptyText(item.automationId)
        if (id) {
          sshItemIds.add(id)
        }
      }
    }
  }
  const kept = result.automations.filter(isRecordRow).filter((row) => {
    const id = nonEmptyText(row.id)
    return !(id && sshItemIds.has(id)) && !isExcludedAutomationRecord(row, index, isExcludedHost)
  })
  const keptIds = new Set(kept.map((row) => nonEmptyText(row.id) ?? ''))
  return {
    ...result,
    automations: kept,
    ...(Array.isArray(result.items)
      ? {
          items: result.items.filter(
            (item) =>
              isRecordRow(item) &&
              keptIds.has(nonEmptyText(item.automationId) ?? '') &&
              !(isRecordRow(item.selector) && item.selector.kind === 'ssh')
          )
        }
      : {}),
    ...(Array.isArray(result.firedWaits)
      ? { firedWaits: result.firedWaits.filter((id) => typeof id === 'string' && keptIds.has(id)) }
      : {}),
    ...('waits' in result ? { waits: filterAutomationWaitsField(result.waits, keptIds) } : {})
  }
}

export function filterProjectListResult(result: Row, index: ExcludedStoreIndex): unknown {
  if (!Array.isArray(result.projects)) {
    return result
  }
  const projects: Row[] = []
  const oldToNewIndex = new Map<number, number>()
  result.projects.forEach((project, oldIndex) => {
    if (
      !isRecordRow(project) ||
      (nonEmptyText(project.id) && index.excludedProjectIds.has(nonEmptyText(project.id)!))
    ) {
      return
    }
    oldToNewIndex.set(oldIndex, projects.length)
    projects.push(
      Array.isArray(project.sourceRepoIds)
        ? {
            ...project,
            sourceRepoIds: project.sourceRepoIds.filter(
              (repoId) =>
                typeof repoId === 'string' && !isRepoIdExcludedWithHost(repoId, undefined, index)
            )
          }
        : project
    )
  })
  return remapDeferredCatalogIcons({ ...result, projects }, oldToNewIndex)
}

export function filterAutomationRunsResult(
  runtime: RemoteHostAdmissionRuntime,
  result: Row,
  index: ExcludedStoreIndex,
  isExcludedHost: SyncHostExclusionCheck
): unknown {
  const keepRun = (run: Row): boolean => {
    if (
      isExcludedRunContext(run.runContext, index, isExcludedHost) ||
      isExcludedPolicyRow(run, index, isExcludedHost)
    ) {
      return false
    }
    const automationId = nonEmptyText(run.automationId)
    if (!automationId) {
      return true
    }
    if (automationOwnerPreconditionOf(runtime, automationId)?.selector.kind === 'ssh') {
      return false
    }
    try {
      const auto: unknown = showAutomationOf(runtime, automationId)
      return !isRecordRow(auto) || !isExcludedAutomationRecord(auto, index, isExcludedHost)
    } catch {
      return true
    }
  }
  if (isRecordRow(result.run) && !keepRun(result.run)) {
    throw forbiddenRemoteHostError()
  }
  if (!Array.isArray(result.runs)) {
    return result
  }
  const kept = result.runs.filter((row) => isRecordRow(row) && keepRun(row))
  return {
    ...result,
    runs: kept,
    ...('totalCount' in result ? { totalCount: kept.length } : {})
  }
}

export function filterBotGroupsRemoteMembers(
  result: Row,
  isExcludedHost: SyncHostExclusionCheck
): unknown {
  let next: Row = result
  if (Array.isArray(result.groups)) {
    next = {
      ...next,
      groups: result.groups.map((group) =>
        isRecordRow(group) ? filterBotGroupRemoteMembers(group, isExcludedHost) : group
      )
    }
  }
  if (isRecordRow(result.group)) {
    next = { ...next, group: filterBotGroupRemoteMembers(result.group, isExcludedHost) }
  }
  if (Array.isArray(result.clients)) {
    next = {
      ...next,
      clients: result.clients.filter((client) => {
        if (!isRecordRow(client)) {
          return false
        }
        const envId = nonEmptyText(client.environmentId) ?? nonEmptyText(client.onClient)
        return !envId || !isExcludedHost(`runtime:${encodeURIComponent(envId)}`)
      })
    }
  }
  return next
}
