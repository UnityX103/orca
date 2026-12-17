export const WORKTREE_CREATE_COLLISION_CODE = 'worktree_create_collision' as const

// Marks an exhausted name search before any workspace was created.
export class WorktreeCreateCollisionError extends Error {}

export const WORKTREE_CREATE_EXACT_NAME_TAKEN_CODE = 'worktree_create_exact_name_taken' as const

/** An exact-name create refused before creating anything; the trailing code survives Electron's IPC wrapper. */
export class WorktreeCreateExactNameTakenError extends Error {
  readonly code = WORKTREE_CREATE_EXACT_NAME_TAKEN_CODE

  constructor(detail: string) {
    super(`${detail}\n${WORKTREE_CREATE_EXACT_NAME_TAKEN_CODE}`)
    this.name = 'WorktreeCreateExactNameTakenError'
  }
}

export const WORKTREE_CREATE_ENGLISH_BRANCH_REQUIRED_CODE =
  'worktree_create_english_branch_required' as const

/** An exact-name create whose requested new branch contains non-ASCII/Chinese characters. */
export class WorktreeCreateEnglishBranchRequiredError extends Error {
  readonly code = WORKTREE_CREATE_ENGLISH_BRANCH_REQUIRED_CODE

  constructor(detail: string) {
    super(`${detail}\n${WORKTREE_CREATE_ENGLISH_BRANCH_REQUIRED_CODE}`)
    this.name = 'WorktreeCreateEnglishBranchRequiredError'
  }
}
