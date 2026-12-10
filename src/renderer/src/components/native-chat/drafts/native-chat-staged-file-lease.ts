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
