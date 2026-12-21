import { cn } from '@/lib/class-names'

// Let layout handle wrapping and touch targets without JS measurement: docked chat caps the composer at 50% of the pane (8–20 lines, subtracting calc(var(--spacing)*25) for ~98px chrome, and yielding under 60cqh minus chrome/attachment height on short panes so NativeChatDock stays at level 0); launch prompt caps at 10 lines; queued edit at 8 lines.
// An empty launch prompt also grows to fit a wrapping placeholder: a paragraph-wide float that keeps its height, with a zero-width margin box so the caret line stays put.
export function nativeChatComposerEditorClassName({
  launch,
  editSession,
  hasImageAttachments,
  showsIdleHint
}: {
  launch: boolean
  editSession: boolean
  hasImageAttachments: boolean
  showsIdleHint: boolean
}): string {
  return cn(
    'w-full bg-transparent px-2 py-1 text-sm outline-none',
    launch
      ? 'min-h-12 max-h-[calc(10lh+0.5rem)] text-foreground placeholder:text-muted-foreground [&_p.is-editor-empty:only-child]:before:!h-auto [&_p.is-editor-empty:only-child]:before:w-full [&_p.is-editor-empty:only-child]:before:mr-[-100%]'
      : [
          editSession
            ? 'max-h-[calc(8lh+0.5rem)]'
            : hasImageAttachments
              ? 'max-h-[min(clamp(calc(8lh+0.5rem),calc(50cqh-var(--spacing)*25),calc(20lh+0.5rem)),max(3rem,calc(60cqh-var(--spacing)*42.5)))]'
              : 'max-h-[min(clamp(calc(8lh+0.5rem),calc(50cqh-var(--spacing)*25),calc(20lh+0.5rem)),max(3rem,calc(60cqh-var(--spacing)*25)))]',
          'text-chat-foreground-strong placeholder:text-chat-foreground-faint [[data-native-chat-dock-fit~=composer]_[data-native-chat-dock]:has([data-native-chat-question-card])_&]:max-h-[calc(3lh+0.5rem)]'
        ],
    // Under its own row of images, the message box gives up lines before the
    // transcript does, keeping 72 px: its height is its text up to that cap, so a
    // short message stays short. A queued edit keeps its own height.
    !launch &&
      !editSession &&
      hasImageAttachments &&
      '[[data-native-chat-dock-fit~=composer]_[data-native-chat-dock]:not(:has([data-native-chat-question-card]))_&]:max-h-[max(4.5rem,calc(3lh+0.5rem))]',
    // A room's own hint is a reminder, not a status, so it reads paler than faint text.
    showsIdleHint && '[&_p.is-editor-empty:only-child]:before:!text-chat-hint',
    !launch &&
      (editSession ? 'min-h-7 pointer-coarse:min-h-11' : 'min-h-12 pointer-coarse:min-h-14'),
    'overflow-y-auto scrollbar-sleek',
    // Why: the editor is a contenteditable, which `:disabled` never matches.
    '[&[contenteditable=false]]:cursor-not-allowed [&[contenteditable=false]]:opacity-50'
  )
}
