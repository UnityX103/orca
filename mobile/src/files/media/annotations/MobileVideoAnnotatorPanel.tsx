import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { BookmarkPlus, Check, Copy, Pencil, Trash2, X } from 'lucide-react-native'
import {
  NATIVE_CHAT_NOTE_TEXT_MAX,
  formatNativeChatNoteTime,
  type NativeChatMediaNote,
  type NativeChatNoteTimeDigits
} from '../../../../../src/shared/native-chat/media-notes/media-notes-model'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { pressedStyle } from '../../../theme/mobile-theme'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { mobileVideoAnnotatorStylesSheet as stylesSheet } from './mobile-video-annotator-styles'
import { MobileVideoTransportBar } from './MobileVideoTransportBar'

export function MobileVideoAnnotatorPanel({
  playing,
  currentTime,
  duration,
  notes,
  noteTimes,
  timeDigits,
  pending,
  editingId,
  draftText,
  busy,
  savingStash,
  canStash,
  statusMessage,
  onTogglePlay,
  onSeek,
  onStep,
  onDraftTextChange,
  onCommitDraft,
  onCancelDraft,
  onSelectNote,
  onDeleteNote,
  onClearAll,
  onCopyNotes,
  onSaveToStash,
  onExit
}: {
  playing: boolean
  currentTime: number
  duration: number
  notes: readonly NativeChatMediaNote[]
  noteTimes: readonly number[]
  timeDigits: NativeChatNoteTimeDigits
  pending: NativeChatMediaNote | null
  editingId: string | null
  draftText: string
  busy: boolean
  savingStash: boolean
  canStash: boolean
  statusMessage: string | null
  onTogglePlay: () => void
  onSeek: (time: number) => void
  onStep: (deltaSec: number) => void
  onDraftTextChange: (text: string) => void
  onCommitDraft: () => void
  onCancelDraft: () => void
  onSelectNote: (note: NativeChatMediaNote) => void
  onDeleteNote: (id: string) => void
  onClearAll: () => void
  onCopyNotes: () => void
  onSaveToStash: () => void
  onExit: () => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const activeEditorNote =
    pending ?? (editingId ? (notes.find((item) => item.id === editingId) ?? null) : null)
  const canCommit = activeEditorNote !== null && draftText.trim().length > 0 && !busy
  const hasNotes = notes.length > 0

  return (
    <View style={styles.panel}>
      <MobileVideoTransportBar
        playing={playing}
        currentTime={currentTime}
        duration={duration}
        noteTimes={noteTimes}
        busy={busy}
        onTogglePlay={onTogglePlay}
        onSeek={onSeek}
        onStep={onStep}
      />

      {statusMessage ? <Text style={styles.statusLine}>{statusMessage}</Text> : null}

      {activeEditorNote ? (
        <View style={styles.editorBox}>
          <View style={styles.editorHeader}>
            <View style={styles.numberBadge}>
              <Text style={styles.numberBadgeText}>{activeEditorNote.number}</Text>
            </View>
            <Text style={styles.editorTitle}>
              {pending
                ? t('files.videoAnnotate.newNoteAt', 'New note at {{time}}', {
                    time: formatNativeChatNoteTime(activeEditorNote.time ?? currentTime, timeDigits)
                  })
                : t('files.videoAnnotate.editNoteAt', 'Edit note at {{time}}', {
                    time: formatNativeChatNoteTime(activeEditorNote.time ?? currentTime, timeDigits)
                  })}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('common.cancel', 'Cancel')}
              onPress={onCancelDraft}
              style={({ pressed }) => [styles.smallIconButton, pressed && pressedStyle]}
            >
              <X size={14} color={colors.textSecondary} strokeWidth={2.2} />
            </Pressable>
          </View>
          <View style={styles.editorInputRow}>
            <TextInput
              autoFocus
              multiline
              maxLength={NATIVE_CHAT_NOTE_TEXT_MAX}
              value={draftText}
              onChangeText={onDraftTextChange}
              placeholder={t(
                'files.videoAnnotate.notePlaceholder',
                'Describe what to change here…'
              )}
              placeholderTextColor={colors.textMuted}
              style={styles.editorInput}
            />
            <Pressable
              accessibilityRole="button"
              disabled={!canCommit}
              onPress={onCommitDraft}
              style={({ pressed }) => [
                styles.commitButton,
                !canCommit && styles.disabled,
                pressed && pressedStyle
              ]}
            >
              <Check size={16} color={colors.onAccent} strokeWidth={2.5} />
            </Pressable>
          </View>
        </View>
      ) : (
        <View style={styles.notesSection}>
          <View style={styles.notesHeader}>
            <Text style={styles.notesTitle}>
              {hasNotes
                ? t('files.videoAnnotate.notesCount', 'Annotations ({{count}})', {
                    count: notes.length
                  })
                : t('files.videoAnnotate.tapHint', 'Tap video to pin or drag to box a region')}
            </Text>
            <View style={styles.notesHeaderRight}>
              {notes.length > 1 ? (
                <Pressable
                  accessibilityRole="button"
                  disabled={busy}
                  onPress={onClearAll}
                  style={({ pressed }) => [styles.clearButton, pressed && pressedStyle]}
                >
                  <Text style={styles.clearButtonText}>{t('common.clear', 'Clear')}</Text>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={onExit}
                style={({ pressed }) => [styles.exitButton, pressed && pressedStyle]}
              >
                <Text style={styles.exitButtonText}>{t('files.videoAnnotate.done', 'Done')}</Text>
              </Pressable>
            </View>
          </View>
          {hasNotes ? (
            <ScrollView
              style={styles.notesList}
              contentContainerStyle={styles.notesListContent}
              keyboardShouldPersistTaps="handled"
            >
              {notes.map((note) => (
                <View key={note.id} style={styles.noteRow}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => onSelectNote(note)}
                    style={({ pressed }) => [styles.noteRowMain, pressed && pressedStyle]}
                  >
                    <View style={styles.numberBadge}>
                      <Text style={styles.numberBadgeText}>{note.number}</Text>
                    </View>
                    <View style={styles.noteBody}>
                      <Text style={styles.noteText} numberOfLines={2}>
                        {note.text}
                      </Text>
                      {note.time !== undefined ? (
                        <Text style={styles.noteTime}>
                          {formatNativeChatNoteTime(note.time, timeDigits)}
                        </Text>
                      ) : null}
                    </View>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('common.edit', 'Edit')}
                    disabled={busy}
                    onPress={() => onSelectNote(note)}
                    style={({ pressed }) => [styles.smallIconButton, pressed && pressedStyle]}
                  >
                    <Pencil size={13} color={colors.textSecondary} strokeWidth={2} />
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('common.delete', 'Delete')}
                    disabled={busy}
                    onPress={() => onDeleteNote(note.id)}
                    style={({ pressed }) => [styles.smallIconButton, pressed && pressedStyle]}
                  >
                    <Trash2 size={13} color={colors.statusRed} strokeWidth={2} />
                  </Pressable>
                </View>
              ))}
            </ScrollView>
          ) : null}
        </View>
      )}

      {/* Strictly two delivery exits on mobile: copy text or save into this workspace's stash (never direct send). */}
      <View style={styles.footerActions}>
        <Pressable
          accessibilityRole="button"
          disabled={!hasNotes || busy}
          onPress={onCopyNotes}
          style={({ pressed }) => [
            styles.copyButton,
            (!hasNotes || busy) && styles.disabled,
            pressed && pressedStyle
          ]}
        >
          <Copy size={14} color={colors.textPrimary} strokeWidth={2} />
          <Text style={styles.copyButtonText}>
            {t('files.videoAnnotate.copyNotes', 'Copy annotations')}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={!hasNotes || !canStash || busy}
          onPress={onSaveToStash}
          style={({ pressed }) => [
            styles.stashButton,
            (!hasNotes || !canStash || busy) && styles.disabled,
            pressed && pressedStyle
          ]}
        >
          {savingStash ? (
            <ActivityIndicator size="small" color={colors.onAccent} />
          ) : (
            <BookmarkPlus size={14} color={colors.onAccent} strokeWidth={2.2} />
          )}
          <Text style={styles.stashButtonText}>
            {savingStash
              ? t('files.videoAnnotate.savingStash', 'Saving…')
              : t('files.videoAnnotate.saveToStash', 'Save to stash')}
          </Text>
        </Pressable>
      </View>
    </View>
  )
}
