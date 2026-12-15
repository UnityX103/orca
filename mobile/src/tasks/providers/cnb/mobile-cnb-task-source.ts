import type { CnbTaskKind } from '../../../../../src/shared/cnb/cnb-tasks'
import { translate } from '../../../i18n/mobile-i18n'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { mapWithConcurrency, taskTime } from '../../item-detail/mobile-tasks-item-mapping'
import type { TaskItem } from '../../mobile-tasks-project-workspace-types'
import type { RepoSummary } from '../../mobile-tasks-provider-detail-types'
import type { CnbTaskPreset } from '../../mobile-tasks-view-state-types'
import { buildPartialRepositoryNotice } from '../../repositories/mobile-tasks-repository-presentation'
import { GITHUB_REPO_CONCURRENCY } from '../../task-list/mobile-tasks-options'
import { cnbViewerRead, cnbWorkItemListRead } from './mobile-cnb-operations'
import {
  buildCnbListFilters,
  cnbTaskFailureMessage,
  createCnbTask,
  rowMatchesCnbPreset
} from './mobile-cnb-task-mapping'

export type CnbItemsPageResult = {
  items: Extract<TaskItem, { provider: 'cnb' }>[]
  hasNextPage: boolean
  matchedRepoCount: number
  failedCount: number
  viewerUsername?: string | null
  notice?: string
}

async function resolveCnbViewerForPreset(
  client: RpcClient,
  preset: CnbTaskPreset,
  cachedViewer: string | null
): Promise<string | null> {
  if (preset !== 'mine' && preset !== 'reviewing') {
    return cachedViewer
  }
  if (cachedViewer) {
    return cachedViewer
  }
  const reply = await cnbViewerRead.request(client)
  const interpreted = cnbViewerRead.interpret(reply)
  if (!interpreted.accepted) {
    return null
  }
  if (!interpreted.value.ok) {
    if (interpreted.value.reason === 'not-connected') {
      throw new Error(cnbTaskFailureMessage('not-connected', translate))
    }
    return null
  }
  return interpreted.value.username.trim() || null
}

export async function fetchCnbItemsPage(args: {
  client: RpcClient
  repos: RepoSummary[]
  kind: CnbTaskKind
  preset: CnbTaskPreset
  query: string
  page: number
  viewerUsername: string | null
  live: () => boolean
}): Promise<CnbItemsPageResult> {
  const { client, repos, kind, preset, query, page, live } = args
  const resolvedViewer = await resolveCnbViewerForPreset(client, preset, args.viewerUsername)
  if (!live()) {
    return {
      items: [],
      hasNextPage: false,
      matchedRepoCount: 0,
      failedCount: 0,
      viewerUsername: resolvedViewer
    }
  }
  const filters = buildCnbListFilters({
    kind,
    preset,
    keyword: query,
    viewerUsername: resolvedViewer
  })
  const results = await mapWithConcurrency(repos, GITHUB_REPO_CONCURRENCY, async (repo) => {
    if (!live()) {
      return { kind: 'skipped' as const }
    }
    try {
      const reply = await cnbWorkItemListRead.request(client, {
        repo: `id:${repo.id}`,
        kind,
        filters,
        page
      })
      const result = cnbWorkItemListRead.interpret(reply)
      if (!result.ok) {
        return { kind: 'failed' as const, reason: result.reason }
      }
      if (result.skippedNonCnb) {
        return { kind: 'skipped' as const }
      }
      const items = result.items
        .filter((row) => rowMatchesCnbPreset(kind, preset, row))
        .map((row) => createCnbTask(repo, row, kind))
      return {
        kind: 'loaded' as const,
        items,
        hasNextPage: result.hasNextPage
      }
    } catch (err) {
      return {
        kind: 'failed' as const,
        reason: err instanceof Error ? err.message : 'request-failed'
      }
    }
  })

  const loaded = results.filter(
    (entry): entry is Extract<(typeof results)[number], { kind: 'loaded' }> =>
      entry.kind === 'loaded'
  )
  const failed = results.filter(
    (entry): entry is Extract<(typeof results)[number], { kind: 'failed' }> =>
      entry.kind === 'failed'
  )
  const notConnected = failed.find((entry) => entry.reason === 'not-connected')
  if (notConnected && loaded.length === 0) {
    throw new Error(cnbTaskFailureMessage('not-connected', translate))
  }
  const matchedRepoCount = loaded.length + failed.length
  if (matchedRepoCount > 0 && loaded.length === 0) {
    const firstReason = failed[0]?.reason ?? 'request-failed'
    throw new Error(cnbTaskFailureMessage(firstReason, translate))
  }
  const items = loaded
    .flatMap((entry) => entry.items)
    .sort((a, b) => taskTime(b.updatedAt) - taskTime(a.updatedAt))
  return {
    items,
    hasNextPage: loaded.some((entry) => entry.hasNextPage),
    matchedRepoCount,
    failedCount: failed.length,
    viewerUsername: resolvedViewer,
    notice: failed.length > 0 ? buildPartialRepositoryNotice(failed.length, matchedRepoCount) : ''
  }
}
