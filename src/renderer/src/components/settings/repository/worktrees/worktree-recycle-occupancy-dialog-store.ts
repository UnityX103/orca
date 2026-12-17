import { useSyncExternalStore } from 'react'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WorktreeRecycleHostOccupancy } from '../../../../../../shared/worktree/recycle/worktree-recycle-occupancy'

export type RecycleOccupancyBusyAction = 'terminate' | 'retry' | null

export type PendingRecycleOccupancyPrompt = {
  dedupeKey: string
  repoId: string
  hostId: ExecutionHostId
  environmentId?: string
  target: { worktreeId: string; expectedInstanceId: string }
  approvedRuleHash?: string
  expectedRuleHash: string
  workspaceLabel?: string
  occupancy: WorktreeRecycleHostOccupancy
  error: string
  busyAction: RecycleOccupancyBusyAction
  settleOnce: () => void
}

let queue: PendingRecycleOccupancyPrompt[] = []
let activeSnapshot: PendingRecycleOccupancyPrompt | null = null
const listeners = new Set<() => void>()

function emit(): void {
  activeSnapshot = queue[0] ?? null
  for (const listener of listeners) {
    listener()
  }
}

export function recycleOccupancyDedupeKey(
  hostId: ExecutionHostId,
  worktreeId: string,
  expectedInstanceId: string
): string {
  return `${hostId}::${worktreeId}::${expectedInstanceId}`
}

export function hasPendingRecycleOccupancyPrompt(dedupeKey: string): boolean {
  return queue.some((entry) => entry.dedupeKey === dedupeKey)
}

export function getPendingRecycleOccupancyPrompt(
  dedupeKey: string
): PendingRecycleOccupancyPrompt | undefined {
  return queue.find((entry) => entry.dedupeKey === dedupeKey)
}

export function getPendingRecycleOccupancyQueueLength(): number {
  return queue.length
}

export function enqueueRecycleOccupancyPrompt(
  input: Omit<PendingRecycleOccupancyPrompt, 'dedupeKey' | 'error' | 'busyAction'>
): void {
  const dedupeKey = recycleOccupancyDedupeKey(
    input.hostId,
    input.target.worktreeId,
    input.target.expectedInstanceId
  )
  const existingIndex = queue.findIndex((entry) => entry.dedupeKey === dedupeKey)
  if (existingIndex !== -1) {
    const existing = queue[existingIndex]
    queue = queue.map((entry, index) =>
      index === existingIndex
        ? {
            ...existing,
            occupancy: input.occupancy,
            error: ''
          }
        : entry
    )
    emit()
    return
  }
  queue = [
    ...queue,
    {
      ...input,
      dedupeKey,
      error: '',
      busyAction: null
    }
  ]
  emit()
}

export function updateRecycleOccupancyPrompt(
  dedupeKey: string,
  updater: (current: PendingRecycleOccupancyPrompt) => PendingRecycleOccupancyPrompt
): boolean {
  const index = queue.findIndex((entry) => entry.dedupeKey === dedupeKey)
  if (index === -1) {
    return false
  }
  const current = queue[index]
  const next = updater(current)
  if (next === current) {
    return true
  }
  queue = queue.map((entry, i) => (i === index ? next : entry))
  emit()
  return true
}

export function removeRecycleOccupancyPrompt(
  dedupeKey: string
): PendingRecycleOccupancyPrompt | undefined {
  const index = queue.findIndex((entry) => entry.dedupeKey === dedupeKey)
  if (index === -1) {
    return undefined
  }
  const removed = queue[index]
  queue = [...queue.slice(0, index), ...queue.slice(index + 1)]
  emit()
  return removed
}

export function subscribeRecycleOccupancyPrompts(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useActiveRecycleOccupancyPrompt(): PendingRecycleOccupancyPrompt | null {
  return useSyncExternalStore(
    subscribeRecycleOccupancyPrompts,
    () => activeSnapshot,
    () => null
  )
}

export function clearRecycleOccupancyPromptsForTest(): void {
  queue = []
  emit()
}
