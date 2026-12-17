type Row = Record<string, unknown>

const isRow = (value: unknown): value is Row =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined

function collectPaneLeafIds(node: Row, out: string[]): void {
  if (node.type === 'terminal') {
    const leafId = textOf(node.leafId)
    if (leafId) {
      out.push(leafId)
    }
    return
  }
  if (node.type === 'pane-split') {
    if (isRow(node.first)) {
      collectPaneLeafIds(node.first, out)
    }
    if (isRow(node.second)) {
      collectPaneLeafIds(node.second, out)
    }
  }
}

function updatePaneActiveLeaf(node: Row, activeLeafId: string | null): Row {
  if (node.type === 'terminal') {
    return { ...node, active: textOf(node.leafId) === activeLeafId }
  }
  if (node.type === 'pane-split' && isRow(node.first) && isRow(node.second)) {
    return {
      ...node,
      first: updatePaneActiveLeaf(node.first, activeLeafId),
      second: updatePaneActiveLeaf(node.second, activeLeafId)
    }
  }
  return node
}

function pruneVisualPane(node: unknown, keptHandles: ReadonlySet<string>): Row | null {
  if (!isRow(node)) {
    return null
  }
  if (node.type === 'terminal') {
    return keptHandles.has(textOf(node.handle) ?? '') ? node : null
  }
  if (node.type === 'pane-split') {
    const first = pruneVisualPane(node.first, keptHandles)
    const second = pruneVisualPane(node.second, keptHandles)
    return first && second ? { ...node, first, second } : (first ?? second)
  }
  return null
}

function pruneVisualTab(tab: unknown, keptHandles: ReadonlySet<string>): Row | null {
  if (!isRow(tab)) {
    return null
  }
  const prunedPanes = pruneVisualPane(tab.panes, keptHandles)
  if (!prunedPanes) {
    return null
  }
  const leafIds: string[] = []
  collectPaneLeafIds(prunedPanes, leafIds)
  const currentActive = textOf(tab.activeLeafId)
  const activeLeafId =
    currentActive && leafIds.includes(currentActive) ? currentActive : (leafIds[0] ?? null)
  return {
    ...tab,
    activeLeafId,
    panes: updatePaneActiveLeaf(prunedPanes, activeLeafId)
  }
}

function pruneVisualLayoutNode(node: unknown, keptHandles: ReadonlySet<string>): Row | null {
  if (!isRow(node)) {
    return null
  }
  if (node.type === 'group') {
    const tabs = Array.isArray(node.tabs)
      ? node.tabs
          .map((tab) => pruneVisualTab(tab, keptHandles))
          .filter((tab): tab is Row => tab !== null)
      : []
    if (tabs.length === 0) {
      return null
    }
    const currentActive = textOf(node.activeTabId)
    const activeTabId =
      currentActive && tabs.some((tab) => textOf(tab.tabId) === currentActive)
        ? currentActive
        : (textOf(tabs[0]?.tabId) ?? null)
    return { ...node, activeTabId, tabs }
  }
  if (node.type === 'split') {
    const first = pruneVisualLayoutNode(node.first, keptHandles)
    const second = pruneVisualLayoutNode(node.second, keptHandles)
    return first && second ? { ...node, first, second } : (first ?? second)
  }
  return null
}

export function pruneTerminalVisualLayouts(
  layouts: readonly unknown[],
  keptHandles: ReadonlySet<string>,
  keptWorktreeIds: ReadonlySet<string>
): Row[] {
  return layouts
    .map((layout): Row | null => {
      if (!isRow(layout) || !keptWorktreeIds.has(textOf(layout.worktreeId) ?? '')) {
        return null
      }
      const root = pruneVisualLayoutNode(layout.root, keptHandles)
      return root ? { ...layout, root } : null
    })
    .filter((layout): layout is Row => layout !== null)
}
