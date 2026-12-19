import { useMemo } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { formatNativeChatNoteTime } from '../../../../../src/shared/native-chat/media-notes/media-notes-model'
import { parseVideoChapters } from '../../../../../src/shared/native-chat/media-notes/native-chat-video-chapters'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { pressedStyle } from '../../../theme/mobile-theme'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { mobileVideoAnnotatorStylesSheet } from './mobile-video-annotator-styles'

export function MobileVideoChapters({
  title,
  time,
  duration,
  onSeek
}: {
  title: string
  time: number
  duration: number
  onSeek: (time: number) => void
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(mobileVideoAnnotatorStylesSheet)
  const chapters = useMemo(
    () => parseVideoChapters(title).filter((point) => point.time < duration),
    [title, duration]
  )
  if (!chapters.length) {
    return null
  }
  const current = chapters.findLastIndex((point) => point.time <= time)
  return (
    <View style={[styles.panel, { maxHeight: '40%' }]}>
      <Text style={styles.timeReadout}>
        {t('files.filePreviewScreen.videoChapters', 'Jump points')}
      </Text>
      <ScrollView style={styles.notesList} contentContainerStyle={styles.notesListContent}>
        {chapters.map((point, index) => (
          <Pressable
            key={point.time}
            accessibilityRole="button"
            accessibilityState={{ selected: index === current }}
            onPress={() => onSeek(point.time)}
            style={({ pressed }) => [styles.noteRow, { minHeight: 44 }, pressed && pressedStyle]}
          >
            <Text style={[styles.noteTime, index === current && { color: colors.accentBlue }]}>
              {formatNativeChatNoteTime(point.time, Number.isInteger(point.time) ? 0 : 3)}
            </Text>
            <Text
              style={[
                styles.noteText,
                { flex: 1 },
                index === current && { color: colors.accentBlue }
              ]}
            >
              {point.label}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  )
}
