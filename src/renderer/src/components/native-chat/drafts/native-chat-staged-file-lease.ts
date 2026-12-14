type StagedDraftPaths = { paths: Set<string>; draftPaths: Set<string>; leases: Set<Set<string>> }

export function leaseStagedDraftPaths<T extends StagedDraftPaths>(
  paths: readonly string[],
  current: () => T,
  prune: (files: T) => void
): () => void {
  const files = current()
  const lease = new Set(paths.filter((path) => files.paths.has(path)))
  if (!lease.size) {
    return () => {}
  }
  const addedToDraft = [...lease].filter((path) => !files.draftPaths.has(path))
  files.leases.add(lease)
  for (const path of addedToDraft) {
    files.draftPaths.add(path)
  }
  return () => {
    const owner = current()
    owner.leases.delete(lease)
    for (const path of addedToDraft) {
      owner.draftPaths.delete(path)
    }
    prune(owner)
  }
}

export function pickCapturedStagedLease(
  files: { heldInputs: Set<Set<string>>; leases: Set<Set<string>> } | undefined,
  paths: readonly string[]
): Set<string> {
  const matching = [...(files?.heldInputs ?? [])].filter(
    (held) => paths.length === held.size && paths.every((path) => held.has(path))
  )
  // Two held messages naming the same files each take their own set; a retry re-adopts its leased one.
  return matching.find((held) => !files?.leases.has(held)) ?? matching[0] ?? new Set(paths)
}

export function canAbortCapturedStagedPath(
  owner: { draftPaths: Set<string>; heldInputs: Set<Set<string>>; leases: Set<Set<string>> },
  lease: Set<string>,
  path: string
): boolean {
  return (
    !owner.draftPaths.has(path) &&
    ![...owner.heldInputs, ...owner.leases].some((set) => set !== lease && set.has(path))
  )
}
