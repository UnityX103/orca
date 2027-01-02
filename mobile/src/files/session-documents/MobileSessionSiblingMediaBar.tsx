import { useEffect, useMemo, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronLeft, ChevronRight } from 'lucide-react-native'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { MobileLoadErrorState, MobileStateView } from '../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import { feedback, pressedStyle, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { MobileFileMediaPreview } from '../media/MobileFileMediaPreview'
import {
  isSwipeableMobileMediaPath,
  resolveSessionMediaTabSiblings,
  type MobileWorktreeMediaSibling
} from '../media/mobile-swipeable-media'
import { useWorktreeMediaSiblings } from '../media/use-worktree-media-siblings'
import { MobilePanZoomImage } from '../media/presentation/MobilePanZoomImage'
import { MobileMediaSwipeStage } from '../media/presentation/MobileMediaSwipeStage'
import type { MobileMediaSwipe } from '../media/presentation/mobile-media-swipe'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import { loadMobileFilePreview } from '../preview/mobile-file-preview-request'
import type { MobileFilePreviewResult } from '../preview/mobile-file-preview-response'

export type MobileSessionFileMediaContext = {
  hostId: string
  executionHost?: ExecutionHostId
  worktreeId: string
  rpcClient: RpcClient | null
  isDiff: boolean
  activeTabId: string
  sessionTabs: readonly MobileSessionTab[]
  switchSessionTab: (tab: MobileSessionTab) => void
}

export function buildSessionFileMediaContext(
  controller: Pick<
    MobileSessionFileMediaContext,
    'hostId' | 'worktreeId' | 'sessionTabs' | 'switchSessionTab'
  > & { client: RpcClient | null },
  tab: { id: string; diffSource?: unknown },
  executionHost?: ExecutionHostId
): MobileSessionFileMediaContext {
  return {
    hostId: controller.hostId,
    executionHost,
    worktreeId: controller.worktreeId,
    rpcClient: controller.client,
    isDiff: tab.diffSource !== undefined,
    activeTabId: tab.id,
    sessionTabs: controller.sessionTabs,
    switchSessionTab: controller.switchSessionTab
  }
}

export function useSessionFileMediaNavigation(
  relativePath: string,
  mediaSession: MobileSessionFileMediaContext | undefined
): {
  swipe: MobileMediaSwipe | null
  browsedSibling: MobileWorktreeMediaSibling | null
  positionLabel: string | null
} {
  const [browsedSibling, setBrowsedSibling] = useState<MobileWorktreeMediaSibling | null>(null)
  const normalizedPath = relativePath.replace(/\\/g, '/')
  const isMediaFile = isSwipeableMobileMediaPath(normalizedPath)
  const tabSiblings = useMemo(
    () =>
      mediaSession && isMediaFile
        ? resolveSessionMediaTabSiblings(mediaSession.sessionTabs, mediaSession.activeTabId)
        : null,
    [isMediaFile, mediaSession]
  )
  const useTabSwipe = tabSiblings !== null && tabSiblings.items.length > 1
  const folderBrowseEnabled =
    Boolean(mediaSession) && !mediaSession?.isDiff && isMediaFile && !useTabSwipe
  const activeBrowsePath = browsedSibling?.relativePath ?? normalizedPath
  const folderSiblings = useWorktreeMediaSiblings({
    hostId: mediaSession?.hostId,
    executionHost: mediaSession?.executionHost,
    worktreeId: mediaSession?.worktreeId,
    client: mediaSession?.rpcClient ?? null,
    relativePath: activeBrowsePath,
    enabled: folderBrowseEnabled
  })
  const useFolderSwipe =
    folderBrowseEnabled && folderSiblings.items.length > 1 && folderSiblings.index !== -1
  const swipe = useMemo<MobileMediaSwipe | null>(() => {
    if (useTabSwipe && mediaSession && tabSiblings) {
      return {
        onPrevious: tabSiblings.previous
          ? () => mediaSession.switchSessionTab(tabSiblings.previous!)
          : null,
        onNext: tabSiblings.next ? () => mediaSession.switchSessionTab(tabSiblings.next!) : null
      }
    }
    if (useFolderSwipe) {
      const select = (sibling: MobileWorktreeMediaSibling) =>
        setBrowsedSibling(sibling.relativePath === normalizedPath ? null : sibling)
      return {
        onPrevious: folderSiblings.previous ? () => select(folderSiblings.previous!) : null,
        onNext: folderSiblings.next ? () => select(folderSiblings.next!) : null
      }
    }
    return null
  }, [folderSiblings, mediaSession, normalizedPath, tabSiblings, useFolderSwipe, useTabSwipe])
  return {
    swipe,
    browsedSibling: useFolderSwipe ? browsedSibling : null,
    positionLabel: useFolderSwipe
      ? `${folderSiblings.index + 1} / ${folderSiblings.items.length}`
      : null
  }
}

export function MobileSessionSiblingMediaBar({
  name,
  positionLabel,
  onPrevious,
  onNext
}: {
  name: string
  positionLabel: string
  onPrevious: (() => void) | null
  onNext: (() => void) | null
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.bar}>
      <Pressable
        style={({ pressed }) => [
          styles.stepButton,
          !onPrevious && { opacity: feedback.disabledOpacity },
          pressed && pressedStyle
        ]}
        disabled={!onPrevious}
        onPress={onPrevious ?? undefined}
        accessibilityRole="button"
        accessibilityLabel={t('chat.nativeChatImageViewer.previousImage', 'Previous image')}
      >
        <ChevronLeft size={18} color={colors.textPrimary} strokeWidth={2} />
      </Pressable>
      <View style={styles.titleBlock}>
        <Text style={styles.title} numberOfLines={1} ellipsizeMode="middle">
          {name}
        </Text>
        <Text style={styles.counter}>{positionLabel}</Text>
      </View>
      <Pressable
        style={({ pressed }) => [
          styles.stepButton,
          !onNext && { opacity: feedback.disabledOpacity },
          pressed && pressedStyle
        ]}
        disabled={!onNext}
        onPress={onNext ?? undefined}
        accessibilityRole="button"
        accessibilityLabel={t('chat.nativeChatImageViewer.nextImage', 'Next image')}
      >
        <ChevronRight size={18} color={colors.textPrimary} strokeWidth={2} />
      </Pressable>
    </View>
  )
}

/** Loads and previews a sibling worktree image/video inside a session file tab without opening extra desktop tabs. */
export function MobileSessionSiblingMediaContent({
  client,
  worktreeId,
  relativePath,
  title,
  swipe
}: {
  client: MobileFilePreviewRpcSender | null
  worktreeId: string
  relativePath: string
  title: string
  swipe: MobileMediaSwipe
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [preview, setPreview] = useState<MobileFilePreviewResult>({
    status: 'loading',
    message: t('files.filePreviewScreen.loading', 'Loading preview...')
  })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    setPreview({
      status: 'loading',
      message: t('files.filePreviewScreen.loading', 'Loading preview...')
    })
    if (!client) {
      setPreview({
        status: 'waiting',
        message: t('common.waitingForHost', 'Waiting for your computer…'),
        reconnect: true
      })
      return
    }
    void loadMobileFilePreview(client, { source: 'worktree', worktreeId, relativePath }).then(
      (result) => {
        if (active) {
          setPreview(result)
        }
      },
      (error: unknown) => {
        if (active) {
          setPreview({
            status: 'error',
            message:
              error instanceof Error
                ? error.message
                : t('files.filePreviewScreen.loadFailed', 'Unable to load preview'),
            reconnect: false
          })
        }
      }
    )
    return () => {
      active = false
    }
  }, [attempt, client, relativePath, t, worktreeId])

  if (preview.status === 'loading') {
    return (
      <MobileMediaSwipeStage swipe={swipe}>
        <MobileStateView loading title={preview.message} />
      </MobileMediaSwipeStage>
    )
  }
  if (preview.status === 'waiting') {
    return (
      <MobileMediaSwipeStage swipe={swipe}>
        <MobileStateView title={preview.message} />
      </MobileMediaSwipeStage>
    )
  }
  if (preview.status === 'error') {
    return (
      <MobileMediaSwipeStage swipe={swipe}>
        <MobileLoadErrorState error={preview.message} onRetry={() => setAttempt((n) => n + 1)} />
      </MobileMediaSwipeStage>
    )
  }
  if (preview.status === 'ready' && preview.kind === 'media') {
    return (
      <MobileFileMediaPreview media={preview.media} client={client} title={title} swipe={swipe} />
    )
  }
  if (preview.status === 'ready' && preview.kind === 'image') {
    return (
      <View style={styles.imageStage}>
        <MobilePanZoomImage
          uri={preview.dataUri}
          swipe={swipe}
          onError={() =>
            setPreview({
              status: 'error',
              message: t('files.filePreviewScreen.loadFailed', 'Unable to load preview'),
              reconnect: false
            })
          }
          label={t('session.fileReader.imageLabel', '{{title}} image', { title })}
        />
      </View>
    )
  }
  return (
    <MobileMediaSwipeStage swipe={swipe}>
      <MobileLoadErrorState
        error={t('files.filePreviewScreen.loadFailed', 'Unable to load preview')}
      />
    </MobileMediaSwipeStage>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  stepButton: {
    width: 32,
    height: 32,
    borderRadius: radii.tile,
    alignItems: 'center',
    justifyContent: 'center'
  },
  titleBlock: {
    flex: 1,
    minWidth: 0,
    alignItems: 'center',
    justifyContent: 'center'
  },
  title: {
    color: colors.textPrimary,
    fontSize: typography.metaSize,
    fontWeight: '500'
  },
  counter: {
    color: colors.textSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums']
  },
  imageStage: {
    flex: 1,
    backgroundColor: colors.bgBase
  }
}))
