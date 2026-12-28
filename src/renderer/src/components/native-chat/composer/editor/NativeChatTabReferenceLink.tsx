import type { KeyboardEvent, MouseEvent } from 'react'
import { Node, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import { cn } from '@/lib/class-names'
import {
  activateWorkspaceTabById,
  useWorkspaceTabDisplayName
} from '../../tab-reference/native-chat-tab-lookup'
import {
  promptLeafString,
  TAB_REFERENCE_NODE
} from '../../../../store/native-chat/drafts/native-chat-prompt-document-text'

export function NativeChatTabReferenceLink({ node, selected }: NodeViewProps): React.JSX.Element {
  const tabId = String(node.attrs.tabId ?? '')
  const fallbackLabel = String(node.attrs.label ?? '')
  const label = useWorkspaceTabDisplayName(tabId, fallbackLabel)

  const handleOpen = (event: MouseEvent | KeyboardEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    activateWorkspaceTabById(tabId)
  }

  return (
    <NodeViewWrapper
      as="span"
      className="inline"
      contentEditable={false}
      data-native-chat-tab-reference={tabId}
    >
      <a
        role="link"
        tabIndex={0}
        data-orca-tab-link={tabId}
        title={tabId}
        className={cn(
          'inline cursor-pointer underline underline-offset-2 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          selected && 'bg-accent/60 ring-1 ring-ring'
        )}
        onMouseDown={(event) => event.preventDefault()}
        onClick={handleOpen}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            handleOpen(event)
          }
        }}
      >
        {label}
      </a>
    </NodeViewWrapper>
  )
}

/** A workspace tab dropped into the composer: renders as a hyperlink with the tab's name, backed by its ID. */
export const NativeChatTabReference = Node.create({
  name: TAB_REFERENCE_NODE,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addNodeView: () => ReactNodeViewRenderer(NativeChatTabReferenceLink),
  addAttributes: () => ({
    tabId: { default: '' },
    label: { default: '' }
  }),
  renderText: ({ node }) => promptLeafString(TAB_REFERENCE_NODE, node.attrs),
  renderHTML: ({ node }) => [
    'span',
    { 'data-native-chat-tab-reference': node.attrs.tabId },
    promptLeafString(TAB_REFERENCE_NODE, node.attrs)
  ]
})
