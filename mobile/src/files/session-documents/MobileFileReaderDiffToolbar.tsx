import { Platform, Pressable, Text, View } from 'react-native'
import { Check, Copy, MessageSquare, Send } from 'lucide-react-native'
import { pressedStyle } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { stylesSheet } from '../../session/mobile-session-styles'
import { useThemedStyles } from '../../theme/themed-styles'

type Props = {
  count: number
  canCopyNotes: boolean
  copied: boolean
  copiedLabel: string
  canSendNotes: boolean
  copyAnnouncement: React.ReactNode
  noteAnnouncement: { id: number; text: string } | null
  onCopyAll: () => void
  onSendAll: () => void
}

export function MobileFileReaderDiffToolbar({
  count,
  canCopyNotes,
  copied,
  copiedLabel,
  canSendNotes,
  copyAnnouncement,
  noteAnnouncement,
  onCopyAll,
  onSendAll
}: Props) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()

  return (
    <View style={styles.diffNotesToolbar}>
      {copyAnnouncement}
      {Platform.OS === 'web' ? (
        <View
          aria-live="polite"
          pointerEvents="none"
          style={{
            position: 'absolute',
            width: 1,
            height: 1,
            overflow: 'hidden',
            opacity: 0
          }}
        >
          {noteAnnouncement && <Text key={noteAnnouncement.id}>{noteAnnouncement.text}</Text>}
        </View>
      ) : null}
      <View style={styles.diffNotesTitleRow}>
        <MessageSquare size={14} color={colors.textSecondary} strokeWidth={2.2} />
        <Text style={styles.diffNotesTitle}>
          {count === 0
            ? t('session.fileReader.noReviewNotes', 'No review notes')
            : count === 1
              ? t('session.fileReader.reviewNotes_one', '{{count}} review note', { count })
              : t('session.fileReader.reviewNotes_other', '{{count}} review notes', {
                  count
                })}
        </Text>
      </View>
      <View style={styles.diffNotesActions}>
        <Pressable
          style={({ pressed }) => [
            styles.diffNotesActionButton,
            !canCopyNotes && styles.diffCommentButtonDisabled,
            pressed && pressedStyle
          ]}
          disabled={!canCopyNotes}
          onPress={onCopyAll}
          accessibilityLabel={t('session.fileReader.copyReviewNotes', 'Copy review notes')}
        >
          {copied ? (
            <Check size={13} color={colors.textSecondary} strokeWidth={2.2} />
          ) : (
            <Copy size={13} color={colors.textSecondary} strokeWidth={2.2} />
          )}
          <Text style={styles.diffNotesActionText}>
            {copied ? copiedLabel : t('common.copy', 'Copy')}
          </Text>
        </Pressable>
        <Pressable
          style={({ pressed }) => [
            styles.diffNotesActionButton,
            !canSendNotes && styles.diffCommentButtonDisabled,
            pressed && pressedStyle
          ]}
          disabled={!canSendNotes}
          onPress={onSendAll}
          accessibilityLabel={t('session.fileReader.sendReviewNotes', 'Send review notes to AI')}
        >
          <Send size={13} color={colors.textSecondary} strokeWidth={2.2} />
          <Text style={styles.diffNotesActionText}>{t('session.fileReader.send', 'Send')}</Text>
        </Pressable>
      </View>
    </View>
  )
}
