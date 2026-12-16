import { useContext } from 'react'
import { Keyboard, Pressable, Text, View } from 'react-native'
import { Bookmark, BookmarkPlus } from 'lucide-react-native'
import {
  COMPOSER_CONTROL_HIT_SLOP,
  composerInputStylesSheet as inputStylesSheet
} from '../../../components/composer-input/composer-input-styles'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { radii, spacing } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { MobileNativeChatRowOverlaysContext } from '../transcript/message-actions/mobile-native-chat-row-overlays'
import type { MobileNativeChatImageSource } from '../visual/mobile-native-chat-image-preview'
import { useOptionalMobilePromptStash } from './MobilePromptStashContext'
import { MobilePromptStashSheet } from './MobilePromptStashSheet'

export function MobilePromptStashButton({
  imageSource,
  hasComposerDraft,
  disabled = false
}: {
  imageSource?: MobileNativeChatImageSource
  hasComposerDraft: boolean
  disabled?: boolean
}): React.JSX.Element | null {
  const stash = useOptionalMobilePromptStash()
  const { imageSource: contextImageSource } = useContext(MobileNativeChatRowOverlaysContext)
  const resolvedImageSource = imageSource ?? contextImageSource
  const inputStyles = useThemedStyles(inputStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  if (!stash) {
    return null
  }
  const count = stash.entries.length
  if (!stash.supported || (count === 0 && !hasComposerDraft)) {
    return null
  }
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          count > 0
            ? t('chat.stash.openCount', 'Workspace stash ({{count}})', { count })
            : t('chat.stash.open', 'Workspace stash')
        }
        disabled={disabled}
        hitSlop={COMPOSER_CONTROL_HIT_SLOP}
        onPress={() => {
          Keyboard.dismiss()
          void stash.refresh()
          stash.setOpen(true)
        }}
        style={({ pressed }) => [
          count > 0 ? styles.countPill : inputStyles.controlButton,
          pressed && inputStyles.pressed
        ]}
      >
        {count > 0 ? (
          <View style={styles.countInner}>
            <Bookmark size={14} color={colors.accentBlue} strokeWidth={2.2} />
            <Text style={styles.countText}>{count}</Text>
          </View>
        ) : (
          <BookmarkPlus size={18} color={colors.textSecondary} strokeWidth={2} />
        )}
      </Pressable>
      <MobilePromptStashSheet
        stash={stash}
        imageSource={resolvedImageSource}
        hasComposerDraft={hasComposerDraft}
        disabled={disabled}
      />
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  countPill: {
    height: 32,
    minWidth: 36,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.composerControl,
    alignItems: 'center',
    justifyContent: 'center'
  },
  countInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4
  },
  countText: {
    fontSize: 12,
    lineHeight: 15,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    color: colors.textPrimary
  }
}))
