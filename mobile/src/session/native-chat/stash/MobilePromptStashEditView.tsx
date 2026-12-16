import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View
} from 'react-native'
import { Film, Image as ImageIcon, X } from 'lucide-react-native'
import type {
  PromptStashEntry,
  PromptStashImage
} from '../../../../../src/shared/native-chat/prompt-stash/prompt-stash-types'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { pressedStyle } from '../../../theme/mobile-theme'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useMobileComposerImagePreview } from '../composer/attachments/use-mobile-composer-image-preview'
import type { MobileNativeChatImageSource } from '../visual/mobile-native-chat-image-preview'
import { mobilePromptStashStylesSheet as stylesSheet } from './mobile-prompt-stash-styles'

export function MobilePromptStashThumb({
  image,
  imageSource,
  onRemove
}: {
  image: PromptStashImage
  imageSource: MobileNativeChatImageSource | undefined
  onRemove?: () => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const preview = useMobileComposerImagePreview(
    { id: image.id, path: image.path, previewUri: '' },
    imageSource
  )
  const fileName = image.unavailableName ?? image.path.split(/[\\/]/).pop() ?? image.id
  return (
    <View style={styles.thumbWrap}>
      {preview.uri ? (
        <Image
          source={{ uri: preview.uri }}
          style={styles.thumbImage}
          resizeMode="cover"
          onError={preview.onError}
        />
      ) : (
        <View style={styles.thumbFallback}>
          {preview.loading ? (
            <ActivityIndicator size="small" color={colors.textSecondary} />
          ) : (
            <ImageIcon size={16} color={colors.textSecondary} strokeWidth={1.8} />
          )}
        </View>
      )}
      <Text style={styles.thumbLabel} numberOfLines={1} ellipsizeMode="middle">
        {fileName}
      </Text>
      {onRemove ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('chat.stash.removeAttachment', 'Remove attachment')}
          onPress={onRemove}
          style={({ pressed }) => [styles.thumbRemove, pressed && pressedStyle]}
        >
          <X size={12} color={colors.onAccent} strokeWidth={2.5} />
        </Pressable>
      ) : null}
    </View>
  )
}

export function MobilePromptStashEditView({
  entry,
  text,
  images,
  busy,
  canSave,
  imageSource,
  onChangeText,
  onRemoveImage,
  onBack,
  onSave
}: {
  entry: PromptStashEntry
  text: string
  images: readonly PromptStashImage[]
  busy: boolean
  canSave: boolean
  imageSource: MobileNativeChatImageSource | undefined
  onChangeText: (value: string) => void
  onRemoveImage: (id: string) => void
  onBack: () => void
  onSave: () => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <>
      <SheetHeader
        title={t('chat.stash.editTitle', 'Edit stash')}
        onBack={{
          label: t('common.back', 'Back'),
          onPress: onBack,
          disabled: busy
        }}
        trailing={{
          label: t('common.save', 'Save'),
          onPress: onSave,
          disabled: !canSave,
          busy
        }}
      />
      <ScrollView
        style={styles.body}
        contentContainerStyle={styles.editBodyContent}
        keyboardShouldPersistTaps="handled"
      >
        {entry.source?.kind === 'video-notes' ? (
          <View style={styles.sourcePill}>
            <Film size={13} color={colors.textSecondary} strokeWidth={2} />
            <Text style={styles.sourceText} numberOfLines={1} ellipsizeMode="middle">
              {entry.source.mediaPath ?? entry.source.mediaName ?? ''}
            </Text>
          </View>
        ) : null}
        <TextInput
          multiline
          value={text}
          onChangeText={onChangeText}
          editable={!busy}
          placeholder={t('chat.stash.editPlaceholder', 'Edit stashed content')}
          placeholderTextColor={colors.textMuted}
          textAlignVertical="top"
          style={styles.editInput}
        />
        {images.length > 0 ? (
          <View style={styles.editImagesSection}>
            <Text style={styles.sectionLabel}>
              {t('chat.stash.attachmentsLabel', 'Attached frames ({{count}})', {
                count: images.length
              })}
            </Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.thumbStrip}
            >
              {images.map((image) => (
                <MobilePromptStashThumb
                  key={image.id}
                  image={image}
                  imageSource={imageSource}
                  onRemove={() => onRemoveImage(image.id)}
                />
              ))}
            </ScrollView>
          </View>
        ) : null}
      </ScrollView>
    </>
  )
}
