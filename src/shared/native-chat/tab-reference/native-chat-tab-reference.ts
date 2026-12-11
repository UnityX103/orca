export const ORCA_TAB_REFERENCE_PREFIX = 'orca-tab:'

export type NativeChatTabReference = {
  tabId: string
  label: string
}

const TAB_REFERENCE_TOKEN_RE = /\[((?:\\[\\[\]]|[^\\[\]\n])+)\]\(orca-tab:([^\s)]+)\)/g

function sanitizeTabLabel(label: string, fallback: string): string {
  const cleaned = label.replace(/[\r\n\u2028\u2029]+/g, ' ').trim()
  return cleaned || fallback
}

function escapeTabLabel(label: string): string {
  return label.replace(/[\\[\]]/g, '\\$&')
}

function unescapeTabLabel(label: string): string {
  return label.replace(/\\(.)/g, '$1')
}

export function tabReferenceHref(tabId: string): string {
  // Encode parentheses too so file-path tab IDs like `dir (1)/a.ts` cannot close Markdown links early.
  const encoded = encodeURIComponent(tabId).replace(/[()]/g, (ch) => (ch === '(' ? '%28' : '%29'))
  return `${ORCA_TAB_REFERENCE_PREFIX}${encoded}`
}

export function parseTabReferenceHref(href: string | null | undefined): string | null {
  if (!href || !href.startsWith(ORCA_TAB_REFERENCE_PREFIX)) {
    return null
  }
  const encoded = href.slice(ORCA_TAB_REFERENCE_PREFIX.length)
  if (!encoded) {
    return null
  }
  try {
    const decoded = decodeURIComponent(encoded)
    return decoded || null
  } catch {
    return null
  }
}

export function tabReferenceToken(reference: NativeChatTabReference): string {
  const label = sanitizeTabLabel(reference.label, reference.tabId)
  return `[${escapeTabLabel(label)}](${tabReferenceHref(reference.tabId)})`
}

export function splitTabReferences(text: string): (string | NativeChatTabReference)[] {
  if (!text.includes(ORCA_TAB_REFERENCE_PREFIX)) {
    return text ? [text] : []
  }
  const parts: (string | NativeChatTabReference)[] = []
  let start = 0
  for (const match of text.matchAll(TAB_REFERENCE_TOKEN_RE)) {
    const tabId = parseTabReferenceHref(`${ORCA_TAB_REFERENCE_PREFIX}${match[2]}`)
    if (!tabId) {
      continue
    }
    if (match.index > start) {
      parts.push(text.slice(start, match.index))
    }
    parts.push({
      tabId,
      label: unescapeTabLabel(match[1])
    })
    start = match.index + match[0].length
  }
  if (start < text.length) {
    parts.push(text.slice(start))
  }
  return parts
}
