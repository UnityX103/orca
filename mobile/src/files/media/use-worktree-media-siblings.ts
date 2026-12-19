import { useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { useHostQuery } from '../../query/host-query'
import { hostQueryKey } from '../../query/host-query-key'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useWorkspaceClient } from '../../worktree/execution-hosts/use-workspace-client'
import { fileDirectoryQuery, type DirectoryRead } from '../explorer/mobile-file-explorer-operations'
import type { MobileFilePreviewRouteState } from '../preview/mobile-file-preview-route'
import { previewSourceFromRoute, sourceKeyForPreview } from '../preview/mobile-file-preview-source'
import type { MobileMediaSwipe } from './presentation/mobile-media-swipe'
import {
  isSwipeableMobileMediaPath,
  parentRelativePathOf,
  resolveWorktreeMediaSiblings,
  type MobileMediaSiblingNavigation,
  type MobileWorktreeMediaSibling
} from './mobile-swipeable-media'

export type PreviewMediaNavigation = {
  swipe: MobileMediaSwipe
  positionLabel: string
}

const EMPTY_SIBLINGS: MobileMediaSiblingNavigation<MobileWorktreeMediaSibling> = {
  items: [],
  index: -1,
  previous: null,
  next: null
}

/**
 * Resolves sibling images and videos in the same worktree directory, sharing the File Explorer's
 * TanStack Query cache so opening a media file from Files needs zero extra RPC round-trips.
 */
export function useWorktreeMediaSiblings(args: {
  hostId: string | undefined
  executionHost: ExecutionHostId | undefined
  worktreeId: string | undefined
  client: RpcClient | null
  relativePath: string | undefined
  enabled?: boolean
}): MobileMediaSiblingNavigation<MobileWorktreeMediaSibling> {
  const { hostId, executionHost, worktreeId, client, relativePath, enabled = true } = args
  const queryClient = useQueryClient()
  const active =
    enabled &&
    Boolean(hostId) &&
    Boolean(worktreeId) &&
    Boolean(relativePath) &&
    isSwipeableMobileMediaPath(relativePath ?? '')
  const parentDir = active && relativePath ? parentRelativePathOf(relativePath) : ''
  const target = useMemo(
    () => ({ exec: executionHost ?? 'local', worktree: worktreeId ?? '' }),
    [executionHost, worktreeId]
  )
  const dirQuery = useHostQuery(
    fileDirectoryQuery,
    { hostId: hostId ?? '', client: active ? client : null },
    target,
    { relativePath: parentDir },
    { enabled: active }
  )
  // Older hosts cache the whole file tree under the root query key (`relativePath: ''`).
  const legacyRoot =
    active && !dirQuery.data && parentDir !== '' && hostId
      ? queryClient.getQueryData<DirectoryRead>(
          hostQueryKey(hostId, fileDirectoryQuery.family, target, { relativePath: '' })
        )
      : undefined
  const read = dirQuery.data ?? (legacyRoot?.kind === 'legacy' ? legacyRoot : undefined)
  return useMemo(() => {
    if (!active || !relativePath) {
      return EMPTY_SIBLINGS
    }
    return resolveWorktreeMediaSiblings(read, parentDir, relativePath)
  }, [active, parentDir, read, relativePath])
}

/** Keeps worktree media swipe stepping in-place so Back returns directly to the opener. */
export function useWorktreePreviewMediaNavigation(
  route: MobileFilePreviewRouteState,
  executionHost: ExecutionHostId | undefined
): {
  effectiveRoute: MobileFilePreviewRouteState
  documentKey: string
  mediaNav: PreviewMediaNavigation | null
} {
  const baseRouteKey = route.ok
    ? JSON.stringify([
        route.params.hostId,
        executionHost,
        sourceKeyForPreview(previewSourceFromRoute(route.params))
      ])
    : JSON.stringify(['invalid', route.message])
  const [swipedFile, setSwipedFile] = useState<{
    baseRouteKey: string
    relativePath: string
    name: string
  } | null>(null)
  const activeSwipe = swipedFile && swipedFile.baseRouteKey === baseRouteKey ? swipedFile : null
  const effectiveRoute = useMemo<MobileFilePreviewRouteState>(() => {
    if (!route.ok || !activeSwipe || route.params.source === 'terminalArtifact') {
      return route
    }
    return {
      ok: true,
      params: {
        ...route.params,
        relativePath: activeSwipe.relativePath,
        videoChapters:
          activeSwipe.relativePath === route.params.relativePath
            ? route.params.videoChapters
            : undefined,
        name: activeSwipe.name,
        line: undefined,
        column: undefined
      }
    }
  }, [activeSwipe, route])
  const worktreeParams =
    effectiveRoute.ok &&
    effectiveRoute.params.source !== 'terminalArtifact' &&
    effectiveRoute.params.source !== 'chatAttachment'
      ? effectiveRoute.params
      : null
  const { client } = useWorkspaceClient(worktreeParams?.hostId)
  const siblings = useWorktreeMediaSiblings({
    hostId: worktreeParams?.hostId,
    executionHost,
    worktreeId: worktreeParams?.worktreeId,
    client,
    relativePath: worktreeParams?.relativePath,
    enabled: Boolean(
      worktreeParams?.relativePath && isSwipeableMobileMediaPath(worktreeParams.relativePath)
    )
  })
  const mediaNav = useMemo<PreviewMediaNavigation | null>(() => {
    if (siblings.items.length < 2 || siblings.index === -1) {
      return null
    }
    return {
      swipe: {
        onPrevious: siblings.previous
          ? () =>
              setSwipedFile({
                baseRouteKey,
                relativePath: siblings.previous!.relativePath,
                name: siblings.previous!.name
              })
          : null,
        onNext: siblings.next
          ? () =>
              setSwipedFile({
                baseRouteKey,
                relativePath: siblings.next!.relativePath,
                name: siblings.next!.name
              })
          : null
      },
      positionLabel: `${siblings.index + 1} / ${siblings.items.length}`
    }
  }, [baseRouteKey, siblings])
  const documentKey = JSON.stringify(
    effectiveRoute.ok
      ? [
          effectiveRoute.params.hostId,
          executionHost,
          sourceKeyForPreview(previewSourceFromRoute(effectiveRoute.params))
        ]
      : ['invalid', effectiveRoute.message]
  )
  return { effectiveRoute, documentKey, mediaNav }
}
