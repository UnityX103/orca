import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import type {
  PrepareEjectAction,
  PrepareEjectActionSelection,
  PrepareEjectResult
} from '#shared/worktree/recycle/worktree-prepare-eject-types'

function stringFlag(flags: Map<string, string | boolean>, name: string): string | undefined {
  const value = flags.get(name)
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function collectActionFlags(flags: Map<string, string | boolean>, rawArgs?: string[]): string[] {
  const collected: string[] = []
  if (rawArgs && rawArgs.length > 0) {
    for (let i = 0; i < rawArgs.length; i += 1) {
      const arg = rawArgs[i]
      if (arg === '--action' && rawArgs[i + 1]) {
        collected.push(rawArgs[i + 1]!.trim())
        i += 1
      } else if (arg?.startsWith('--action=')) {
        collected.push(arg.slice('--action='.length).trim())
      }
    }
  }
  if (collected.length === 0) {
    const single = stringFlag(flags, 'action')
    if (single) {
      collected.push(single)
    }
  }
  return collected.filter(Boolean)
}

function parseRepoIdSelector(raw: string | undefined): string {
  if (!raw) {
    throw new Error('Missing required --repo id:<repoId> flag.')
  }
  const repoId = raw.startsWith('id:') ? raw.slice(3).trim() : raw.trim()
  if (!repoId) {
    throw new Error('Expected --repo id:<repoId> with a non-empty repository id.')
  }
  return repoId
}

function parseActionSelections(
  rawActions: string[],
  commitMessage?: string
): PrepareEjectActionSelection[] {
  const validActions = new Set<PrepareEjectAction>([
    'keep-offline',
    'mark-done-recycle',
    'commit-and-push'
  ])
  return rawActions.map((entry) => {
    const eq = entry.lastIndexOf('=')
    if (eq <= 0) {
      throw new Error(
        `Invalid --action "${entry}". Use <worktreeId>=keep-offline|mark-done-recycle|commit-and-push.`
      )
    }
    const worktreeId = entry.slice(0, eq).trim()
    const action = entry.slice(eq + 1).trim() as PrepareEjectAction
    if (!worktreeId || !validActions.has(action)) {
      throw new Error(
        `Invalid --action "${entry}". Allowed actions: keep-offline, mark-done-recycle, commit-and-push.`
      )
    }
    return {
      worktreeId,
      action,
      ...(action === 'commit-and-push' && commitMessage ? { commitMessage } : {})
    }
  })
}

function formatPrepareEjectResult(result: PrepareEjectResult): string {
  if (result.mode === 'preview') {
    const lines = [
      `Prepare-eject preview (planId: ${result.planId})`,
      `Volume: ${result.volume.mountPath} [${result.volume.state}, epoch ${result.mountEpoch}]`,
      `Pools on volume: ${result.pools.length} | Workspaces: ${result.workspaces.length}`
    ]
    for (const warning of result.warnings) {
      lines.push(`Warning: ${warning}`)
    }
    for (const ws of result.workspaces) {
      lines.push(
        `- ${ws.displayName} (${ws.worktreeId}) [${ws.branch || 'detached'}] default=${ws.defaultAction}${ws.blockedReasons.length ? ` blockers=${ws.blockedReasons.join('; ')}` : ''}`
      )
    }
    lines.push(`Token: ${result.token}`)
    return lines.join('\n')
  }
  if (result.mode === 'cancel') {
    return result.cancelled
      ? `Cancelled prepare-eject plan ${result.planId}.`
      : `Prepare-eject plan ${result.planId} was not active.`
  }
  const statusLine = result.volumeUnmounted
    ? result.safeToUnplugWholeDisk
      ? 'Volume unmounted. Safe to unplug whole disk.'
      : `Current volume unmounted, but sibling volumes remain mounted: ${result.otherMountedVolumesOnSameDisk.join(', ')}. Do not unplug the physical disk yet.`
    : `Unmount did not complete. Blockers: ${result.blockers.join('; ') || 'unknown'}`
  return [
    statusLine,
    ...result.outcomes.map(
      (item) =>
        `- ${item.worktreeId}: ${item.action} -> ${item.status}${item.reason ? ` (${item.reason})` : ''}`
    )
  ].join('\n')
}

export const WORKTREE_EXTERNAL_HANDLERS: Record<string, CommandHandler> = {
  'worktree external prepare-eject': async ({ flags, rawArgs, client, cwd, json }) => {
    const repoId = parseRepoIdSelector(stringFlag(flags, 'repo'))
    const cancelPlanId = stringFlag(flags, 'cancel')
    if (cancelPlanId) {
      const response = await client.call('worktree.prepareEject', {
        mode: 'cancel',
        repoId,
        planId: cancelPlanId
      })
      printResult(response, json, (value) => formatPrepareEjectResult(value as PrepareEjectResult))
      return
    }
    const applyPlanId = stringFlag(flags, 'apply')
    if (applyPlanId) {
      const token = stringFlag(flags, 'token')
      if (!token) {
        throw new Error('Applying a prepare-eject plan requires --token <token> from preview.')
      }
      const selections = parseActionSelections(
        collectActionFlags(flags, rawArgs),
        stringFlag(flags, 'message')
      )
      const response = await client.call('worktree.prepareEject', {
        mode: 'apply',
        repoId,
        planId: applyPlanId,
        token,
        callerCwd: cwd,
        selections,
        ...(flags.get('confirm-unsaved') === true ? { confirmedUnsavedBuffers: true } : {})
      })
      printResult(response, json, (value) => formatPrepareEjectResult(value as PrepareEjectResult))
      return
    }
    const response = await client.call('worktree.prepareEject', {
      mode: 'preview',
      repoId,
      callerCwd: cwd
    })
    printResult(response, json, (value) => formatPrepareEjectResult(value as PrepareEjectResult))
  }
}
