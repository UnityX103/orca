export type FileShareTarget =
  | { worktreeId: string; relativePath: string }
  | { attachmentPath: string; worktreeId?: string }
  | { worktreeId: string; absolutePath: string; grantId: string }

export type FileSaveDestination = 'photos' | 'downloads' | 'sheet'

// cancel stops a download the user walked away from, so no share sheet opens over the next screen.
export type FileSharer = {
  share: (file: FileShareTarget) => Promise<void>
  save?: (file: FileShareTarget) => Promise<FileSaveDestination>
  cancel: () => void
  cancelSave?: () => void
}

// A refusal retrying cannot fix (too large, outdated host, permission denied), with copy the page can show as is.
export class FileShareRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FileShareRefusedError'
  }
}
