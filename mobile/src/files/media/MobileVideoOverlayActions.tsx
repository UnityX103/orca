import { Pressable, Text, View } from 'react-native'
import { Download, Highlighter } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { pressedStyle, radii, spacing } from '../../theme/mobile-theme'

const PILL_STYLE = {
  flexDirection: 'row' as const,
  alignItems: 'center' as const,
  gap: 6,
  paddingHorizontal: spacing.md,
  paddingVertical: 7,
  borderRadius: radii.pill,
  backgroundColor: 'rgba(18, 18, 20, 0.78)',
  borderWidth: 1,
  borderColor: 'rgba(255, 255, 255, 0.18)'
}

export function MobileVideoOverlayActions({
  showSave,
  saving,
  onSave,
  showAnnotate,
  noteCount,
  onAnnotate
}: {
  showSave: boolean
  saving: boolean
  onSave: () => void
  showAnnotate: boolean
  noteCount: number
  onAnnotate: () => void
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  if (!showSave && !showAnnotate) {
    return null
  }
  return (
    <View
      style={{
        position: 'absolute',
        top: spacing.md,
        right: spacing.md,
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.xs,
        zIndex: 6
      }}
    >
      {showSave ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('files.filePreviewSave.saveToDevice', 'Save to device')}
          accessibilityState={{ busy: saving }}
          disabled={saving}
          onPress={onSave}
          style={({ pressed }) => [
            PILL_STYLE,
            saving && { opacity: 0.65 },
            pressed && pressedStyle
          ]}
        >
          <Download size={14} color={colors.onAccent} strokeWidth={2.2} />
          <Text style={{ fontSize: 13, fontWeight: '600', color: colors.onAccent }}>
            {saving
              ? t('files.filePreviewSave.savingShort', 'Saving…')
              : t('files.filePreviewSave.saveToDevice', 'Save to device')}
          </Text>
        </Pressable>
      ) : null}
      {showAnnotate ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('files.videoAnnotate.annotate', 'Annotate video')}
          onPress={onAnnotate}
          style={({ pressed }) => [PILL_STYLE, pressed && pressedStyle]}
        >
          <Highlighter size={14} color={colors.onAccent} strokeWidth={2.2} />
          <Text style={{ fontSize: 13, fontWeight: '600', color: colors.onAccent }}>
            {noteCount > 0
              ? `${t('files.videoAnnotate.annotateShort', 'Annotate')} (${noteCount})`
              : t('files.videoAnnotate.annotateShort', 'Annotate')}
          </Text>
        </Pressable>
      ) : null}
    </View>
  )
}
