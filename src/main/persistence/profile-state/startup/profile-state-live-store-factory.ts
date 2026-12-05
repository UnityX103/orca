import { dirname } from 'node:path'
import type { OnboardingAgentSurfaceCohort } from '../../../../shared/telemetry/telemetry-settings-types'
import { Store } from '../../loading-store/store'
import {
  prepareProfileStateStore,
  type ProfileStateStoreFactoryOptions,
  type ProfileStateStoreFactoryResult
} from './profile-state-store-factory'
import {
  ProfileStateWorkerAuthority,
  type ProfileStateWorkerAuthorityOptions
} from '../profile-state-worker-authority'

/** Publish state only after a worker owns its exact bootstrap revision. */
export async function createLiveProfileStateStore(
  options: ProfileStateStoreFactoryOptions & {
    assignOnboardingAgentSurfaceCohort?: () => OnboardingAgentSurfaceCohort
  },
  workerOptions: ProfileStateWorkerAuthorityOptions = {}
): Promise<ProfileStateStoreFactoryResult> {
  const { initialState: initial, ...prepared } = prepareProfileStateStore(options)

  // Consume before retirement to preserve the bootstrap revision fence.
  const parsed = initial.takeParsedState?.()
  const serializedState = initial.serializedState
  const authority = new ProfileStateWorkerAuthority(
    initial.authority.retireForWorker(),
    workerOptions
  )
  try {
    const { loadRecycleJournal } =
      await import('../../../workspaces/recycle/worktree-recycle-journal')
    await Promise.all([authority.ready, loadRecycleJournal(dirname(options.dataFile))])
    const initialAuthorityState = initial.takeParsedState
      ? { authority, takeParsedState: () => parsed }
      : { authority, serializedState }
    const store = new Store({
      dataFile: options.dataFile,
      storageAuthority: options.storageAuthority,
      initializeHomeWorkspace: options.initializeHomeWorkspace,
      assignOnboardingAgentSurfaceCohort:
        prepared.classification === 'neither'
          ? options.assignOnboardingAgentSurfaceCohort
          : undefined,
      profileStateAuthority: authority,
      initialAuthorityState: {
        ...initialAuthorityState,
        unboundPaneAliases: initial.unboundPaneAliases
      }
    })
    if (
      process.env.ORCA_EXPERIMENTAL_WORKTREE_RECYCLE === '1' &&
      (process.platform === 'win32' || process.platform === 'darwin')
    ) {
      const [{ recoverRecycleTransactions }, { recycleInstanceReader }] = await Promise.all([
        import('../../../workspaces/recycle/worktree-recycle-recovery'),
        import('../../../workspaces/recycle/worktree-recycle-host')
      ])
      await recoverRecycleTransactions(
        store.getProfileStorageDirectory(),
        recycleInstanceReader(store)
      ).catch((error: unknown) =>
        console.warn('[worktree-recycle] Could not recover the pool journal', error)
      )
    }
    return { ...prepared, store }
  } catch (error) {
    try {
      await authority.close()
    } catch (closeError) {
      console.error('[persistence] Failed to close a refused profile writer:', closeError)
    }
    throw error
  }
}
