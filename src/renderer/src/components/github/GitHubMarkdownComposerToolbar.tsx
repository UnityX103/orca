import type React from 'react'
import { Paperclip } from 'lucide-react'
import type { Editor } from '@tiptap/react'
import { Button } from '@/components/ui/button'
import { RichMarkdownToolbar } from '@/components/editor/rich-markdown/commands/RichMarkdownToolbar'
import { useTranslate } from '@/i18n/use-translate'

export function GitHubMarkdownComposerToolbar({
  editor,
  disabled,
  onToggleLink,
  onImagePick,
  onAttachFile
}: {
  editor: Editor | null
  disabled: boolean
  onToggleLink: () => void
  onImagePick: () => void
  onAttachFile?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const markdownToolbar = (
    <RichMarkdownToolbar editor={editor} onToggleLink={onToggleLink} onImagePick={onImagePick} />
  )
  if (!onAttachFile) {
    return markdownToolbar
  }
  return (
    <div className="github-markdown-composer-tabbar-toolbar gap-2 pl-2">
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="shrink-0"
        disabled={disabled}
        onClick={onAttachFile}
        aria-label={t('auto.components.github.GitHubMarkdownComposer.attachFile', 'Attach a file')}
      >
        <Paperclip className="size-3.5 shrink-0" />
      </Button>
      {markdownToolbar}
    </div>
  )
}
