import { useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native'
import {
  Bookmark,
  BookmarkPlus,
  Copy,
  Film,
  Paperclip,
  Pencil,
  RotateCcw,
  Trash2
} from 'lucide-react-native'
import type {
  PromptStashEntry,
  PromptStashImage
} from '../../../../../src/shared/native-chat/prompt-stash/prompt-stash-types'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { pressedStyle } from '../../../theme/mobile-theme'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import type { MobileNativeChatImageSource } from '../visual/mobile-native-chat-image-preview'
import type { MobilePromptStashController } from './use-mobile-prompt-stash'
import { MobilePromptStashEditView, MobilePromptStashThumb } from './MobilePromptStashEditView'
import { mobilePromptStashStylesSheet as stylesSheet } from './mobile-prompt-stash-styles'

function formatAgeLabel(createdAt: number): string {
  const diffMin = Math.max(0, Math.floor((Date.now() - createdAt) / 60_000))
  if (diffMin < 1) {
    return 'now'
  }
  if (diffMin < 60) {
    return `${diffMin}m`
  }
  const diffHr = Math.floor(diffMin / 60)
  return diffHr < 24 ? `${diffHr}h` : `${Math.floor(diffHr / 24)}d`
}

export function MobilePromptStashSheet({
  stash,
  imageSource,
  hasComposerDraft,
  disabled = false
}: {
  stash: MobilePromptStashController
  imageSource: MobileNativeChatImageSource | undefined
  hasComposerDraft: boolean
  disabled?: boolean
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [editingEntry, setEditingEntry] = useState<PromptStashEntry | null>(null)
  const [editText, setEditText] = useState('')
  const [editImages, setEditImages] = useState<readonly PromptStashImage[]>([])

  const activeEditingEntry = stash.open ? editingEntry : null

  const closeSheet = (): void => {
    setEditingEntry(null)
    stash.setOpen(false)
  }

  const beginEdit = (entry: PromptStashEntry): void => {
    setEditingEntry(entry)
    setEditText(entry.draft.text)
    setEditImages(entry.draft.images)
  }

  const saveEdit = async (): Promise<void> => {
    if (!activeEditingEntry) {
      return
    }
    const ok = await stash.editEntry(activeEditingEntry.id, {
      ...activeEditingEntry.draft,
      text: editText,
      images: editImages
    })
    if (ok) {
      setEditingEntry(null)
    }
  }

  const canSaveEdit =
    activeEditingEntry !== null &&
    !stash.busy &&
    (editText.trim().length > 0 || editImages.length > 0)

  return (
    <BottomDrawer
      visible={stash.open}
      onClose={closeSheet}
      dismissible={!stash.busy}
      fillAvailable
      contentScrollable={false}
    >
      <View style={styles.container}>
        {activeEditingEntry ? (
          <MobilePromptStashEditView
            entry={activeEditingEntry}
            text={editText}
            images={editImages}
            busy={stash.busy}
            canSave={canSaveEdit}
            imageSource={imageSource}
            onChangeText={setEditText}
            onRemoveImage={(id) => setEditImages((prev) => prev.filter((item) => item.id !== id))}
            onBack={() => setEditingEntry(null)}
            onSave={() => void saveEdit()}
          />
        ) : (
          <>
            <SheetHeader
              title={t('chat.stash.title', 'Workspace stash')}
              subtitle={
                stash.entries.length > 0
                  ? t('chat.stash.countSubtitle', '{{count}} saved in this workspace', {
                      count: stash.entries.length
                    })
                  : undefined
              }
              onClose={closeSheet}
            />
            <ScrollView
              style={styles.body}
              contentContainerStyle={styles.listContent}
              keyboardShouldPersistTaps="handled"
            >
              {hasComposerDraft ? (
                <Pressable
                  accessibilityRole="button"
                  disabled={disabled || stash.busy}
                  onPress={() => void stash.stashCurrentDraft()}
                  style={({ pressed }) => [
                    styles.stashDraftButton,
                    (disabled || stash.busy) && styles.disabled,
                    pressed && pressedStyle
                  ]}
                >
                  <BookmarkPlus size={16} color={colors.onAccent} strokeWidth={2.2} />
                  <Text style={styles.stashDraftButtonLabel}>
                    {t('chat.stash.stashCurrentDraft', 'Stash current draft')}
                  </Text>
                </Pressable>
              ) : null}
              {!stash.supported ? (
                <View style={styles.emptyBox}>
                  <Text style={styles.emptyText}>
                    {t(
                      'chat.stash.hostOutdated',
                      'Update Orca on your computer to sync workspace stash.'
                    )}
                  </Text>
                </View>
              ) : stash.loading && stash.entries.length === 0 ? (
                <View style={styles.emptyBox}>
                  <ActivityIndicator color={colors.textSecondary} />
                </View>
              ) : stash.entries.length === 0 ? (
                <View style={styles.emptyBox}>
                  <Bookmark size={22} color={colors.textMuted} strokeWidth={1.8} />
                  <Text style={styles.emptyText}>
                    {t(
                      'chat.stash.emptyHint',
                      'Video annotations and stashed drafts for this workspace appear here. Apply adds them to the composer without sending.'
                    )}
                  </Text>
                </View>
              ) : (
                stash.entries.map((entry) => {
                  const text = entry.draft.text.trim()
                  return (
                    <View key={entry.id} style={styles.card}>
                      <View style={styles.cardMetaRow}>
                        {entry.source?.kind === 'video-notes' ? (
                          <View style={styles.sourcePill}>
                            <Film size={12} color={colors.textSecondary} strokeWidth={2} />
                            <Text
                              style={styles.sourceText}
                              numberOfLines={1}
                              ellipsizeMode="middle"
                            >
                              {entry.source.mediaPath ?? entry.source.mediaName ?? ''}
                            </Text>
                          </View>
                        ) : (
                          <View style={styles.sourcePill}>
                            <Bookmark size={12} color={colors.textSecondary} strokeWidth={2} />
                            <Text style={styles.sourceText}>
                              {t('chat.stash.draftBadge', 'Draft')}
                            </Text>
                          </View>
                        )}
                        <Text style={styles.metaAge}>{formatAgeLabel(entry.createdAt)}</Text>
                      </View>
                      {text ? (
                        <Text style={styles.cardText} numberOfLines={5}>
                          {text}
                        </Text>
                      ) : null}
                      {entry.draft.images.length > 0 ? (
                        <ScrollView
                          horizontal
                          showsHorizontalScrollIndicator={false}
                          contentContainerStyle={styles.thumbStrip}
                        >
                          {entry.draft.images.map((image) => (
                            <MobilePromptStashThumb
                              key={image.id}
                              image={image}
                              imageSource={imageSource}
                            />
                          ))}
                        </ScrollView>
                      ) : null}
                      <View style={styles.cardActions}>
                        <Pressable
                          accessibilityRole="button"
                          disabled={disabled || stash.busy}
                          onPress={() => void stash.applyEntry(entry)}
                          style={({ pressed }) => [
                            styles.applyButton,
                            (disabled || stash.busy) && styles.disabled,
                            pressed && pressedStyle
                          ]}
                        >
                          <RotateCcw size={13} color={colors.onAccent} strokeWidth={2.2} />
                          <Text style={styles.applyLabel}>{t('chat.stash.apply', 'Apply')}</Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          disabled={stash.busy}
                          onPress={() => beginEdit(entry)}
                          style={({ pressed }) => [
                            styles.secondaryButton,
                            stash.busy && styles.disabled,
                            pressed && pressedStyle
                          ]}
                        >
                          <Pencil size={13} color={colors.textPrimary} strokeWidth={2} />
                          <Text style={styles.secondaryLabel}>{t('common.edit', 'Edit')}</Text>
                        </Pressable>
                        {text ? (
                          <Pressable
                            accessibilityRole="button"
                            disabled={stash.busy}
                            onPress={() => void stash.copyEntry(entry)}
                            style={({ pressed }) => [
                              styles.iconButton,
                              stash.busy && styles.disabled,
                              pressed && pressedStyle
                            ]}
                            accessibilityLabel={t('common.copy', 'Copy')}
                          >
                            <Copy size={14} color={colors.textSecondary} strokeWidth={2} />
                          </Pressable>
                        ) : null}
                        <View style={styles.spacer} />
                        {entry.draft.images.length > 0 ? (
                          <View style={styles.attachBadge}>
                            <Paperclip size={12} color={colors.textMuted} strokeWidth={2} />
                            <Text style={styles.attachCount}>{entry.draft.images.length}</Text>
                          </View>
                        ) : null}
                        <Pressable
                          accessibilityRole="button"
                          disabled={stash.busy}
                          onPress={() => void stash.deleteEntry(entry.id)}
                          style={({ pressed }) => [
                            styles.iconButton,
                            stash.busy && styles.disabled,
                            pressed && pressedStyle
                          ]}
                          accessibilityLabel={t('common.delete', 'Delete')}
                        >
                          <Trash2 size={14} color={colors.statusRed} strokeWidth={2} />
                        </Pressable>
                      </View>
                    </View>
                  )
                })
              )}
              <Text style={styles.footerNote}>
                {t(
                  'chat.stash.footerHint',
                  'Isolated per workspace. Applying places text and frames into the composer without sending.'
                )}
              </Text>
            </ScrollView>
          </>
        )}
      </View>
    </BottomDrawer>
  )
}
