import { useCallback } from 'react'
import { translate } from '../../../i18n/mobile-i18n'
import type { TaskListLoadingModel } from '../../task-list/use-mobile-tasks-task-list-loading'
import { fetchCnbItemsPage } from './mobile-cnb-task-source'

export function useMobileTasksCnbPagination(model: TaskListLoadingModel) {
  const {
    appliedQuery,
    client,
    clientRef,
    cnbHasMore,
    cnbKind,
    cnbPages,
    cnbPaginationLoading,
    cnbPreset,
    cnbViewerUsername,
    loadGenerationRef,
    loading,
    revalidating,
    selectedHostedRepos,
    setCnbHasMore,
    setCnbPages,
    setCnbPaginationLoading,
    setCnbViewerUsername,
    setError,
    setItems,
    tasksSupported
  } = model

  const handleCnbPageChange = useCallback(async (): Promise<void> => {
    if (
      !client ||
      !tasksSupported ||
      loading ||
      revalidating ||
      cnbPaginationLoading ||
      !cnbHasMore ||
      selectedHostedRepos.length === 0
    ) {
      return
    }
    const nextPage = cnbPages.length + 1
    const generation = loadGenerationRef.current
    const requestClient = client
    const isCurrent = () =>
      loadGenerationRef.current === generation && clientRef.current === requestClient
    setCnbPaginationLoading(true)
    setError('')
    try {
      const page = await fetchCnbItemsPage({
        client: requestClient,
        repos: selectedHostedRepos,
        kind: cnbKind,
        preset: cnbPreset,
        query: appliedQuery,
        page: nextPage,
        viewerUsername: cnbViewerUsername,
        live: isCurrent
      })
      if (!isCurrent()) {
        return
      }
      if (page.viewerUsername && page.viewerUsername !== cnbViewerUsername) {
        setCnbViewerUsername(page.viewerUsername)
      }
      if (page.notice) {
        setError(page.notice)
      }
      setCnbHasMore(page.hasNextPage && page.items.length > 0)
      setCnbPages([...cnbPages, page.items])
      setItems((current) => {
        const seen = new Set(current.map((item) => item.key))
        return [
          ...current,
          ...page.items.filter((item) => {
            if (seen.has(item.key)) {
              return false
            }
            seen.add(item.key)
            return true
          })
        ]
      })
    } catch (err) {
      if (isCurrent()) {
        setCnbHasMore(false)
        setError(
          err instanceof Error
            ? err.message
            : translate('tasks.cnb.loadMoreFailed', 'Failed to load more CNB tasks')
        )
      }
    } finally {
      setCnbPaginationLoading(false)
    }
  }, [
    appliedQuery,
    client,
    clientRef,
    cnbHasMore,
    cnbKind,
    cnbPages,
    cnbPaginationLoading,
    cnbPreset,
    cnbViewerUsername,
    loadGenerationRef,
    loading,
    revalidating,
    selectedHostedRepos,
    setCnbHasMore,
    setCnbPages,
    setCnbPaginationLoading,
    setCnbViewerUsername,
    setError,
    setItems,
    tasksSupported
  ])

  return { handleCnbPageChange }
}
