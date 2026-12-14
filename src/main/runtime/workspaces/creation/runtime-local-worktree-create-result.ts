import type { CreateWorktreeResult } from '../../../../shared/worktree/create-types'
import type { GitWorktreeInfo, Worktree } from '../../../../shared/worktree/types'
import type { AddWorktreeResult } from '../../../git/worktrees/worktree-operation-options'
import type { recordCreatedWorktreeLineage } from '../lineage/runtime-worktree-lineage-recording'
import type { startRuntimeLocalWorktreeTerminals } from '../startup/runtime-local-worktree-terminal-startup'
import {
  buildRuntimeSetupReceipt,
  type prepareRuntimeLocalWorktreeSetup
} from './runtime-local-worktree-setup'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'

export function buildLocalManagedWorktreeCreateResult(params: {
  args: Pick<RuntimeManagedWorktreeCreateArgs, 'awaitTerminalProvisioning'>
  worktree: Worktree
  created: GitWorktreeInfo
  addResult: AddWorktreeResult
  reusedFromPool: boolean
  baseFallback?: CreateWorktreeResult['baseFallback']
  metadataResult: ReturnType<typeof recordCreatedWorktreeLineage>
  hasLineageInput: boolean
  preparedSetup: Awaited<ReturnType<typeof prepareRuntimeLocalWorktreeSetup>>
  terminalResult: Awaited<ReturnType<typeof startRuntimeLocalWorktreeTerminals>>
}): CreateWorktreeResult {
  const {
    args,
    worktree,
    created,
    addResult,
    reusedFromPool,
    baseFallback,
    metadataResult,
    hasLineageInput,
    preparedSetup,
    terminalResult
  } = params
  const { lineage, workspaceLineage } = metadataResult
  const { defaultTabs, setupTrustMismatch } = preparedSetup
  return {
    ...(reusedFromPool ? { reusedFromPool: true } : {}),
    worktree: {
      ...worktree,
      parentWorktreeId: lineage?.parentWorktreeId ?? null,
      childWorktreeIds: [],
      lineage,
      workspaceLineage,
      git: created
    },
    ...(hasLineageInput ? metadataResult : {}),
    ...(terminalResult.returnedSetup ? { setup: terminalResult.returnedSetup } : {}),
    ...(args.awaitTerminalProvisioning
      ? {
          setupReceipt: buildRuntimeSetupReceipt(
            preparedSetup,
            terminalResult.didSpawnSetup,
            terminalResult.setupTerminalHandle
          )
        }
      : {}),
    ...(defaultTabs ? { defaultTabs } : {}),
    ...(setupTrustMismatch ? { setupTrustMismatch } : {}),
    ...(terminalResult.warning ? { warning: terminalResult.warning } : {}),
    ...(baseFallback ? { baseFallback } : {}),
    ...(addResult.localBaseRefRefresh
      ? { localBaseRefRefresh: addResult.localBaseRefRefresh }
      : {}),
    ...(addResult.localBaseRefUpdateSuggestion
      ? { localBaseRefUpdateSuggestion: addResult.localBaseRefUpdateSuggestion }
      : {}),
    ...(terminalResult.didSpawnStartup && terminalResult.startupTerminalHandle
      ? {
          startupTerminal: {
            spawned: true,
            handle: terminalResult.startupTerminalHandle,
            ...(terminalResult.startupTerminalTabId
              ? { tabId: terminalResult.startupTerminalTabId }
              : {}),
            ...(terminalResult.startupTerminalPaneKey
              ? { paneKey: terminalResult.startupTerminalPaneKey }
              : {}),
            ...(terminalResult.startupTerminalPtyId
              ? { ptyId: terminalResult.startupTerminalPtyId }
              : {}),
            surface: 'background' as const
          }
        }
      : {})
  }
}
