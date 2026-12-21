import type { ComponentPropsWithoutRef, ElementType, KeyboardEvent, ReactNode } from 'react'
import type { Components, ExtraProps } from 'react-markdown'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { parseTabReferenceHref } from '../../../../../shared/native-chat/tab-reference/native-chat-tab-reference'
import {
  activateWorkspaceTabById,
  useWorkspaceTabDisplayName
} from '../tab-reference/native-chat-tab-lookup'

const TAB_REF_PROPERTY = 'dataOrcaTabRef'

type MarkdownNode = {
  type: string
  url?: string
  value?: string
  data?: { hName?: string; hProperties?: Record<string, string> }
  children?: MarkdownNode[]
}

function markTabLinks(node: MarkdownNode): void {
  for (const child of node.children ?? []) {
    const tabId = child.type === 'link' ? parseTabReferenceHref(child.url) : null
    if (tabId === null) {
      markTabLinks(child)
      continue
    }
    child.data = { hName: 'span', hProperties: { [TAB_REF_PROPERTY]: tabId } }
  }
}

function fallbackTextFromChildren(children: ReactNode): string {
  if (typeof children === 'string') {
    return children
  }
  if (Array.isArray(children)) {
    return children.map(fallbackTextFromChildren).join('')
  }
  return ''
}

function TabReferenceLink({ tabId, children }: { tabId: string; children: ReactNode }) {
  const fallbackLabel = fallbackTextFromChildren(children)
  const label = useWorkspaceTabDisplayName(tabId, fallbackLabel)
  const open = (): void => {
    activateWorkspaceTabById(tabId)
  }
  return (
    <a
      role="link"
      tabIndex={0}
      data-orca-tab-link={tabId}
      title={tabId}
      className="cursor-pointer underline"
      onClick={open}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          open()
        }
      }}
    >
      {label}
    </a>
  )
}

type SpanProps = ComponentPropsWithoutRef<'span'> & ExtraProps

export function createNativeChatTabLinkExtension(
  span?: Components['span']
): Pick<CommentMarkdownExtension, 'remarkPlugins' | 'sanitizeAttributes' | 'components'> {
  const Span: ElementType = span ?? 'span'
  function TabLinkSpan({
    node: _node,
    'data-orca-tab-ref': tabId,
    ...props
  }: SpanProps & { 'data-orca-tab-ref'?: string }): React.JSX.Element {
    return tabId ? (
      <TabReferenceLink tabId={tabId}>{props.children}</TabReferenceLink>
    ) : (
      <Span {...props} />
    )
  }
  return {
    remarkPlugins: [() => markTabLinks],
    sanitizeAttributes: { span: [TAB_REF_PROPERTY] },
    components: { span: TabLinkSpan }
  }
}

export function withNativeChatTabLinks(base: CommentMarkdownExtension): CommentMarkdownExtension {
  const tabs = createNativeChatTabLinkExtension(base.components.span)
  return {
    ...base,
    remarkPlugins: [...base.remarkPlugins, ...tabs.remarkPlugins],
    sanitizeAttributes: {
      ...base.sanitizeAttributes,
      span: [...(base.sanitizeAttributes.span ?? []), ...(tabs.sanitizeAttributes.span ?? [])]
    },
    components: { ...base.components, ...tabs.components }
  }
}
