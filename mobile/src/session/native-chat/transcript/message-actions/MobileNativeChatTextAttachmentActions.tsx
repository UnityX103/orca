import { memo, useMemo } from 'react'
import { Text } from 'react-native'
import {
  nativeChatAttachmentPaths,
  chatTextAttachmentName
} from '../../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { useMobileNativeChatOpenFile } from '../../links/mobile-native-chat-open-file-context'
import { isSwipeableMobileMediaPath } from '../../../../files/media/mobile-swipeable-media'
import { stylesSheet } from '../messages/mobile-native-chat-message-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'

export const TextAttachmentActions = memo(function TextAttachmentActions(props: {
  text: string
  pastedText: string
}) {
  const styles = useThemedStyles(stylesSheet)
  const { text, pastedText } = props
  const onOpenFile = useMobileNativeChatOpenFile()
  const paths = useMemo(() => nativeChatAttachmentPaths(text), [text])
  const mediaSiblings = useMemo(
    () => paths.filter((candidate) => isSwipeableMobileMediaPath(candidate)),
    [paths]
  )
  return paths.map((path) => (
    <Text
      key={path}
      accessibilityRole="button"
      onPress={() =>
        onOpenFile?.(
          path,
          mediaSiblings.length > 1 && mediaSiblings.includes(path) ? { mediaSiblings } : undefined
        )
      }
      style={styles.agentAttribution}
    >
      {chatTextAttachmentName(path, pastedText)}
    </Text>
  ))
})
