import { useCallback, type ComponentProps } from 'react'
import { quoteClaudeInsights } from '#shared/markdown/claude-insight-quotes'
import { MobileMarkdown } from '../../../../components/markdown/MobileMarkdown'
import { useMobileNativeChatOpenFile } from '../../links/mobile-native-chat-open-file-context'

/** Chat markdown: generic markdown with the chat's file opener, so file paths in any chat text open,
 *  and desktop chat's math delimiters. */
export function MobileNativeChatMarkdown(
  props: Omit<ComponentProps<typeof MobileMarkdown>, 'onOpenFile' | 'chatMath' | 'emojiShortcodes'>
): React.JSX.Element {
  const openFile = useMobileNativeChatOpenFile()
  const handleOpenFile = useCallback(
    (pathText: string, anchorOrOptions?: string | { videoChapters?: string }) => {
      if (!openFile) {
        return
      }
      if (anchorOrOptions && typeof anchorOrOptions === 'object') {
        openFile(pathText, anchorOrOptions)
      } else {
        openFile(pathText)
      }
    },
    [openFile]
  )
  return (
    <MobileMarkdown
      {...props}
      content={quoteClaudeInsights(props.content ?? '', props.growing ?? false)}
      chatMath
      emojiShortcodes
      onOpenFile={openFile ? handleOpenFile : undefined}
    />
  )
}
