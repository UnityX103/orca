type SharedWorkspaceFile = { worktreeId: string; relativePath: string }

export type FileShareTarget =
  | SharedWorkspaceFile
  | { attachmentPath: string; worktreeId?: string }
  | { worktreeId: string; absolutePath: string; grantId: string }

export type FileSaveDestination = 'photos' | 'downloads' | 'sheet'

// cancel stops a download the user walked away from, so no share sheet opens over the next screen.
export type FileSharer = {
  share: (file: FileShareTarget) => Promise<void>
  save?: (file: FileShareTarget) => Promise<FileSaveDestination>
  cancel: () => void
  cancelSave?: () => void
  /** Copies a video into the gallery; null where the phone or its app cannot. */
  saveVideo: ((file: SharedWorkspaceFile) => Promise<void>) | null
  cancelVideoSave: () => void
}

// A refusal retrying cannot fix (too large, outdated host, permission denied), with copy the page can show as is.
export class FileShareRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FileShareRefusedError'
  }
}
