import { MobileFileMediaPreview } from '../media/MobileFileMediaPreview'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import { useState, useEffect, useCallback, useMemo } from 'react'
import { FlatList, View, Platform, type ListRenderItem } from 'react-native'
import { MobileMediaSwipeStage } from '../media/presentation/MobileMediaSwipeStage'
import {
  MobileSessionSiblingMediaBar,
  MobileSessionSiblingMediaContent,
  useSessionFileMediaNavigation,
  type MobileSessionFileMediaContext
} from './MobileSessionSiblingMediaBar'
import { MobileFileReaderDiffToolbar } from './MobileFileReaderDiffToolbar'
import {
  buildPlainMobileDiffSyntaxLines,
  highlightMobileDiffLines,
  resolveMobileSyntaxLanguage
} from './mobile-file-syntax'
import { MobileHtmlPreview } from '../preview/documents/MobileHtmlPreview'
import { MobileFilePreviewShareStatus } from '../preview/MobileFilePreviewShareStatus'
import { MobileFilePreviewSourceText } from '../preview/MobileFilePreviewSourceText'
import { useMobileFilePreviewShare } from '../preview/use-mobile-file-preview-share'
import { MobilePanZoomImage } from '../media/presentation/MobilePanZoomImage'
import { MobileSvgPreview } from '../preview/documents/MobileSvgPreview'
import {
  MobilePreviewSourceTabs,
  type MobilePreviewMode
} from '../preview/documents/MobilePreviewSourceTabs'
import { useMobileCopyResult } from '../../platform/clipboard/use-mobile-copy-feedback'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { stylesSheet } from '../../session/mobile-session-styles'
import type { DiffComment } from '../../../../src/shared/file-review/diff-comment-types'
import type {
  DiffCommentActions,
  DiffSyntaxState,
  RenderableDiffLine
} from '../../source-control/review/review-notes/mobile-review-comment-state'
import type { FileDocState } from './session-document-state'
import { DiffLineRow } from '../../source-control/review/review-notes/MobileSessionDiffLineRow'
import { sendableMobileDiffComments } from '../../source-control/review/review-notes/mobile-diff-comments'
import { MobileLoadErrorState, MobileStateView } from '../../components/feedback/MobileStateView'
import { useDurableDraftField } from '../../drafts/durable-draft-fields'
import { useThemedStyles } from '../../theme/themed-styles'

type FileReaderProps = {
  doc: FileDocState | undefined
  client?: MobileFilePreviewRpcSender | null
  worktreeId?: string
  title: string
  relativePath: string
  documentId?: string
  language?: string
  diffCommentActions?: DiffCommentActions
  // Where an unsaved note waits through leaving the file and the app being killed.
  noteDraftKey?: string
  mediaSession?: MobileSessionFileMediaContext
}

export function FileReader(props: FileReaderProps) {
  return (
    <FileReaderDocument key={JSON.stringify([props.documentId, props.relativePath])} {...props} />
  )
}

function FileReaderDocument({
  doc,
  client = null,
  worktreeId,
  title,
  relativePath,
  documentId,
  language,
  diffCommentActions,
  noteDraftKey,
  mediaSession
}: FileReaderProps) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const share = useMobileFilePreviewShare(
    documentId ?? null,
    worktreeId,
    title,
    doc?.status === 'error' ? (doc.sharePath ?? '') : ''
  )
  const { runCopy, copiedKey, copiedLabel, copyAnnouncement } = useMobileCopyResult(
    t('session.useDiffComments.notesCopied', 'Notes copied')
  )
  const diffLanguage = useMemo(
    () =>
      doc?.status === 'ready' && doc.kind === 'diff'
        ? resolveMobileSyntaxLanguage(relativePath || title, language)
        : null,
    [doc, language, relativePath, title]
  )
  const [diffSyntax, setDiffSyntax] = useState<DiffSyntaxState | null>(null)
  const [noteAnnouncement, setNoteAnnouncement] = useState<{ id: number; text: string } | null>(
    null
  )
  const [activeCommentLine, setActiveCommentLine] = useState<number | null>(null)
  const [previewMode, setPreviewMode] = useState<MobilePreviewMode>('preview')
  const {
    swipe: mediaSwipe,
    browsedSibling,
    positionLabel: folderPositionLabel
  } = useSessionFileMediaNavigation(relativePath, mediaSession)
  const [keptNote, setKeptNote] = useDurableDraftField(noteDraftKey ?? null, 'note')
  const [localNote, setLocalNote] = useState('')
  const [commentDraft, setCommentDraft] = noteDraftKey
    ? [keptNote, setKeptNote]
    : [localNote, setLocalNote]
  const plainDiffLines = useMemo(
    () =>
      doc?.status === 'ready' && doc.kind === 'diff'
        ? buildPlainMobileDiffSyntaxLines(doc.lines)
        : [],
    [doc]
  )
  const diffCommentsForFile = useMemo(
    () =>
      diffCommentActions?.comments.filter(
        (comment) => comment.filePath === relativePath && comment.source !== 'markdown'
      ) ?? [],
    [diffCommentActions?.comments, relativePath]
  )
  const diffCommentsByLine = useMemo(() => {
    const map = new Map<number, DiffComment[]>()
    for (const comment of diffCommentsForFile) {
      const list = map.get(comment.lineNumber) ?? []
      list.push(comment)
      map.set(comment.lineNumber, list)
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.createdAt - b.createdAt)
    }
    return map
  }, [diffCommentsForFile])

  // The draft follows the reader to another line and survives Cancel; only a saved note clears it.
  const cancelComment = useCallback(() => setActiveCommentLine(null), [])

  const submitComment = useCallback(
    (lineNumber: number) => {
      if (!diffCommentActions) {
        return
      }
      const note = commentDraft
      void diffCommentActions
        .onAdd(relativePath, lineNumber, note, (text) => {
          setNoteAnnouncement((previous) => ({ id: (previous?.id ?? 0) + 1, text }))
        })
        .then((added) => {
          if (added) {
            setActiveCommentLine(null)
            // Only the saved text; a note typed since in a reopened reader stays.
            setCommentDraft((current) => (current === note ? '' : current))
          }
        })
    },
    [commentDraft, diffCommentActions, relativePath]
  )

  const renderDiffLine: ListRenderItem<RenderableDiffLine> = useCallback(
    ({ item, index }) => (
      <DiffLineRow
        line={item}
        title={title}
        index={index}
        comments={
          item.newLineNumber !== undefined ? (diffCommentsByLine.get(item.newLineNumber) ?? []) : []
        }
        activeCommentLine={activeCommentLine}
        commentDraft={commentDraft}
        commentsBusy={diffCommentActions?.busy === true}
        onStartComment={setActiveCommentLine}
        onCancelComment={cancelComment}
        onDraftChange={setCommentDraft}
        onSubmitComment={submitComment}
        onDeleteComment={(commentId) => {
          if (diffCommentActions) {
            void diffCommentActions.onDelete(commentId)
          }
        }}
      />
    ),
    [
      activeCommentLine,
      cancelComment,
      commentDraft,
      diffCommentActions,
      diffCommentsByLine,
      submitComment,
      title
    ]
  )

  useEffect(() => {
    if (doc?.status !== 'ready' || doc.kind !== 'diff' || !diffLanguage) {
      return undefined
    }

    // Defer highlighting one tick so large diffs appear as plain text immediately.
    const timer = setTimeout(() => {
      setDiffSyntax({
        doc,
        language: diffLanguage,
        lines: highlightMobileDiffLines(doc.lines, diffLanguage)
      })
    }, 0)

    return () => clearTimeout(timer)
  }, [diffLanguage, doc])

  if (folderPositionLabel && browsedSibling && mediaSession && mediaSwipe) {
    return (
      <View style={styles.markdownEditor}>
        <MobileSessionSiblingMediaBar
          name={browsedSibling.name}
          positionLabel={folderPositionLabel}
          onPrevious={mediaSwipe.onPrevious ?? null}
          onNext={mediaSwipe.onNext ?? null}
        />
        <MobileSessionSiblingMediaContent
          key={browsedSibling.relativePath}
          client={client}
          worktreeId={mediaSession.worktreeId}
          relativePath={browsedSibling.relativePath}
          title={browsedSibling.name}
          swipe={mediaSwipe}
        />
      </View>
    )
  }

  if (!doc || doc.status === 'loading') {
    return (
      <MobileMediaSwipeStage swipe={mediaSwipe}>
        <MobileStateView loading title={t('session.fileReader.loading', 'Loading file…')} />
      </MobileMediaSwipeStage>
    )
  }
  if (doc.status === 'error') {
    return (
      <MobileMediaSwipeStage swipe={mediaSwipe}>
        <View style={styles.markdownEditor}>
          {share ? <MobileFilePreviewShareStatus {...share} /> : null}
          <MobileLoadErrorState
            error={doc.message}
            action={
              share && !share.busy && !share.failure
                ? {
                    label: t('files.fileExplorerRowActions.share', 'Share'),
                    onPress: share.onPress
                  }
                : null
            }
          />
        </View>
      </MobileMediaSwipeStage>
    )
  }

  if (doc.kind === 'diff') {
    const activeDiffSyntax =
      diffSyntax?.doc === doc && diffSyntax.language === diffLanguage ? diffSyntax.lines : null
    const count = diffCommentActions?.comments.length ?? 0
    const unsentCommentCount = diffCommentActions
      ? sendableMobileDiffComments(
          diffCommentActions.comments,
          diffCommentActions.sendingCommentIds
        ).length
      : 0
    const commentsBusy = diffCommentActions?.busy === true
    const canCopyNotes = count > 0 && !commentsBusy
    const copied = copiedKey === relativePath
    const canSendNotes = unsentCommentCount > 0 && !commentsBusy
    return (
      <View style={styles.markdownEditor}>
        {diffCommentActions ? (
          <MobileFileReaderDiffToolbar
            count={count}
            canCopyNotes={canCopyNotes}
            copied={copied}
            copiedLabel={copiedLabel}
            canSendNotes={canSendNotes}
            copyAnnouncement={copyAnnouncement}
            noteAnnouncement={noteAnnouncement}
            onCopyAll={() => void runCopy(relativePath, diffCommentActions.onCopyAll)}
            onSendAll={diffCommentActions.onSendAll}
          />
        ) : null}
        <FlatList
          data={activeDiffSyntax ?? plainDiffLines}
          style={styles.filePreviewScroll}
          contentContainerStyle={styles.filePreviewContent}
          keyExtractor={(line, index) =>
            `${index}:${line.kind}:${line.oldLineNumber ?? ''}:${line.newLineNumber ?? ''}`
          }
          renderItem={renderDiffLine}
          initialNumToRender={32}
          maxToRenderPerBatch={48}
          windowSize={7}
          removeClippedSubviews={Platform.OS !== 'web'}
          keyboardShouldPersistTaps="handled"
        />
      </View>
    )
  }

  if (doc.kind === 'media' || doc.kind === 'image') {
    const mediaBody =
      doc.kind === 'media' ? (
        <MobileFileMediaPreview
          media={doc.media}
          client={client}
          title={title}
          swipe={mediaSwipe}
        />
      ) : (
        <View style={styles.imagePreviewContainer}>
          <MobilePanZoomImage
            uri={doc.dataUri}
            swipe={mediaSwipe}
            label={t('session.fileReader.imageLabel', '{{title}} image', { title })}
          />
        </View>
      )
    return folderPositionLabel && mediaSwipe ? (
      <View style={styles.markdownEditor}>
        <MobileSessionSiblingMediaBar
          name={title}
          positionLabel={folderPositionLabel}
          onPrevious={mediaSwipe.onPrevious ?? null}
          onNext={mediaSwipe.onNext ?? null}
        />
        {mediaBody}
      </View>
    ) : (
      mediaBody
    )
  }

  const renderSourceText = (
    content: string,
    options?: { truncated?: boolean; byteLength?: number }
  ) => (
    <View style={styles.markdownEditor}>
      <MobileFilePreviewSourceText
        relativePath={relativePath || title}
        language={language}
        content={content}
        truncated={options?.truncated}
        byteLength={options?.byteLength}
        accessibilityLabel={t('session.fileReader.previewLabel', '{{title}} preview', { title })}
      />
    </View>
  )

  if (doc.kind === 'html') {
    return (
      <View style={styles.markdownEditor}>
        <MobilePreviewSourceTabs
          mode={previewMode}
          onModeChange={setPreviewMode}
          previewLabel={t('components.htmlPreview.previewRenderedHtml', 'Preview rendered HTML')}
          sourceLabel={t('components.htmlPreview.viewHtmlSource', 'View HTML source')}
        />
        <MobileHtmlPreview
          html={doc.content}
          mode={previewMode}
          renderSource={() => renderSourceText(doc.content)}
        />
      </View>
    )
  }

  if (doc.kind === 'svg' && !doc.truncated) {
    return (
      <View style={styles.markdownEditor}>
        <MobilePreviewSourceTabs
          mode={previewMode}
          onModeChange={setPreviewMode}
          previewLabel={t('components.svgPreview.previewDrawing', 'Preview drawing')}
          sourceLabel={t('components.svgPreview.viewSource', 'View SVG source')}
        />
        <MobileSvgPreview
          markup={doc.content}
          title={title}
          mode={previewMode}
          renderSource={() => renderSourceText(doc.content)}
        />
      </View>
    )
  }

  return renderSourceText(doc.content, {
    truncated: doc.truncated,
    byteLength: doc.byteLength
  })
}
