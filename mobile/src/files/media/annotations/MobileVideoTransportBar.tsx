import { Pressable, Text, View } from 'react-native'
import { Pause, Play, RotateCcw, RotateCw } from 'lucide-react-native'
import { formatNativeChatNoteTime } from '../../../../../src/shared/native-chat/media-notes/media-notes-model'
import { NATIVE_CHAT_NOTE_MARK_BLUE } from '../../../../../src/shared/native-chat/media-notes/media-notes-draw-marks'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { pressedStyle } from '../../../theme/mobile-theme'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { mobileVideoAnnotatorStylesSheet as stylesSheet } from './mobile-video-annotator-styles'

export function MobileVideoTransportBar({
  playing,
  currentTime,
  duration,
  noteTimes,
  busy,
  onTogglePlay,
  onSeek,
  onStep
}: {
  playing: boolean
  currentTime: number
  duration: number
  noteTimes: readonly number[]
  busy: boolean
  onTogglePlay: () => void
  onSeek: (time: number) => void
  onStep: (deltaSec: number) => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0

  return (
    <View style={styles.transportRow}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={playing ? t('common.pause', 'Pause') : t('common.play', 'Play')}
        disabled={busy}
        onPress={onTogglePlay}
        style={({ pressed }) => [styles.transportButton, pressed && pressedStyle]}
      >
        {playing ? (
          <Pause size={15} color={colors.textPrimary} strokeWidth={2.2} />
        ) : (
          <Play size={15} color={colors.textPrimary} strokeWidth={2.2} />
        )}
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('files.videoAnnotate.stepBack', 'Back 0.5s')}
        disabled={busy || safeDuration === 0}
        onPress={() => onStep(-0.5)}
        style={({ pressed }) => [
          styles.stepChip,
          (busy || safeDuration === 0) && styles.disabled,
          pressed && pressedStyle
        ]}
      >
        <RotateCcw size={12} color={colors.textSecondary} strokeWidth={2} />
        <Text style={styles.stepText}>{t('files.videoAnnotate.halfSecond', '0.5s')}</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('files.videoAnnotate.stepForward', 'Forward 0.5s')}
        disabled={busy || safeDuration === 0}
        onPress={() => onStep(0.5)}
        style={({ pressed }) => [
          styles.stepChip,
          (busy || safeDuration === 0) && styles.disabled,
          pressed && pressedStyle
        ]}
      >
        <RotateCw size={12} color={colors.textSecondary} strokeWidth={2} />
        <Text style={styles.stepText}>{t('files.videoAnnotate.halfSecond', '0.5s')}</Text>
      </Pressable>
      <View style={styles.scrubberWrap}>
        <div style={{ position: 'relative', width: '100%', display: 'flex', alignItems: 'center' }}>
          <input
            type="range"
            min={0}
            max={safeDuration || 1}
            step={0.05}
            value={Math.min(currentTime, safeDuration || 1)}
            disabled={busy || safeDuration === 0}
            aria-label={t('files.videoAnnotate.timeline', 'Video timeline')}
            onChange={(event) => onSeek(Number(event.target.value))}
            style={{ width: '100%', accentColor: NATIVE_CHAT_NOTE_MARK_BLUE }}
          />
          {safeDuration > 0
            ? noteTimes.map((time) => (
                <span
                  key={time}
                  aria-hidden
                  style={{
                    position: 'absolute',
                    left: `${Math.min(100, Math.max(0, (time / safeDuration) * 100))}%`,
                    bottom: -2,
                    width: 6,
                    height: 6,
                    borderRadius: 999,
                    backgroundColor: NATIVE_CHAT_NOTE_MARK_BLUE,
                    transform: 'translateX(-50%)',
                    pointerEvents: 'none'
                  }}
                />
              ))
            : null}
        </div>
      </View>
      <Text style={styles.timeReadout}>
        {formatNativeChatNoteTime(currentTime, 1)}
        {safeDuration > 0 ? ` / ${formatNativeChatNoteTime(safeDuration, 0)}` : ''}
      </Text>
    </View>
  )
}
