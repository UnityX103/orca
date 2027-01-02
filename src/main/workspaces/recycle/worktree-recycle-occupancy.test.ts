import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnProcess } from '@orca/process-host'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import {
  WorktreeRecycleHostOccupancyError,
  type WorktreeRecycleHostOccupancy
} from '../../../shared/worktree/recycle/worktree-recycle-occupancy'
import { worktreeRecycleSettings } from '../../../shared/worktree/recycle/worktree-recycle-types'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { captureRecycleCheckoutProof, recycleGit } from './worktree-recycle-git'
import { resolveRecycleRule } from './worktree-recycle-rule'
import {
  assertHostRecyclePathUnusedWithGrace,
  clearWorktreeRecycleOccupancyApprovalsForTest,
  setWorktreeRecycleOccupancyDepsForTest,
  terminateHostRecycleOccupyingProcesses,
  type RecycleOccupancyApprovalContext
} from './worktree-recycle-occupancy'
import type * as ProcessWorker from '../../worker-thread-child-process/worker-thread-child-process'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

vi.mock(
  '../../worker-thread-child-process/worker-thread-child-process',
  async (importOriginal) => ({
    ...(await importOriginal<typeof ProcessWorker>()),
    canSpawnOnWorkerThread: () => false
  })
)

const ruleScript =
  process.platform === 'win32'
    ? 'echo {"keep":["cache"],"clean":["Temp"]}'
    : `printf '%s\\n' '{"keep":["cache"],"clean":["Temp"]}'`

function spawnHoldingChild(cwd: string) {
  return spawnProcess({
    program: process.execPath,
    args: ['-e', 'process.stdout.write("ready\\n"); setInterval(() => {}, 1000)'],
    cwd
  })
}

async function waitForReady(child: ReturnType<typeof spawnHoldingChild>): Promise<void> {
  await once(child.stdout!, 'data')
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH')
  }
}

describe('worktree recycle occupancy identity, token, and signal invariants', () => {
  let fixture: string
  let checkout: string

  beforeEach(async () => {
    fixture = await mkdtemp(join(await realpath(tmpdir()), 'orca-recycle-occ-'))
    checkout = join(fixture, 'wt-1')
    await mkdir(checkout)
    clearWorktreeRecycleOccupancyApprovalsForTest()
  })

  afterEach(async () => {
    setWorktreeRecycleOccupancyDepsForTest(null)
    await rm(fixture, { recursive: true, force: true, maxRetries: 3 })
  })

  const makeContext = (overrides?: Partial<RecycleOccupancyApprovalContext>) => ({
    hostId: LOCAL_EXECUTION_HOST_ID,
    worktreeId: `repo-1::${checkout}`,
    expectedInstanceId: 'inst-1',
    expectedRuleHash: 'a'.repeat(64),
    path: checkout,
    physicalPath: checkout,
    checkoutIdentity: 'dev:ino:1',
    ...overrides
  })

  it('refuses to mint a token when mount check fails before occupancy scan', async () => {
    const scanMacHolders = vi.fn(async () => [{ pid: 4242, name: 'node' }])
    setWorktreeRecycleOccupancyDepsForTest({
      platform: 'darwin',
      sleep: async () => {},
      assertMacNoMount: async () => {
        throw new Error(`A filesystem is mounted inside the workspace ${checkout}.`)
      },
      scanMacHolders,
      readOwnChromiumPids: () => new Set()
    })

    await expect(assertHostRecyclePathUnusedWithGrace(checkout, makeContext())).rejects.toThrow(
      'mounted inside the workspace'
    )
    expect(scanMacHolders).not.toHaveBeenCalled()
  })

  it('re-checks fresh lsof when identity read reports absent instead of trusting absence blindly', async () => {
    let scanCount = 0
    const readProcessIdentity = vi.fn(async () => 'absent' as const)
    setWorktreeRecycleOccupancyDepsForTest({
      platform: 'darwin',
      sleep: async () => {},
      assertMacNoMount: async () => {},
      scanMacHolders: async () => {
        scanCount += 1
        // Grace attempts 0..8 (9 scans) still report holder so final attempt enters identity check;
        // scan 10 is the fresh lsof recheck after identity read reports 'absent'.
        return scanCount <= 9 ? [{ pid: 4242, name: 'node' }] : []
      },
      readProcessIdentity,
      readOwnChromiumPids: () => new Set()
    })

    await expect(
      assertHostRecyclePathUnusedWithGrace(checkout, makeContext())
    ).resolves.toBeUndefined()
    expect(readProcessIdentity).toHaveBeenCalledTimes(1)
    expect(scanCount).toBe(10)
  })

  it('distinguishes null Chromium protection set (fail closed) from legitimate empty Set', async () => {
    const row = {
      pid: 4242,
      ppid: 99,
      pgid: 4242,
      startedAt: 'microsecond:1700000000:12345',
      startResolution: 'microsecond' as const
    }
    setWorktreeRecycleOccupancyDepsForTest({
      platform: 'darwin',
      sleep: async () => {},
      assertMacNoMount: async () => {},
      scanMacHolders: async () => [{ pid: 4242, name: 'node' }],
      readProcessIdentity: async () => row,
      readOwnChromiumPids: () => null
    })

    let caught: unknown
    try {
      await assertHostRecyclePathUnusedWithGrace(checkout, makeContext())
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(WorktreeRecycleHostOccupancyError)
    if (!(caught instanceof WorktreeRecycleHostOccupancyError)) {
      throw new Error('Expected WorktreeRecycleHostOccupancyError')
    }
    expect(caught.data.canTerminate).toBe(false)
    expect(caught.data.approvalToken).toBeUndefined()

    setWorktreeRecycleOccupancyDepsForTest({
      platform: 'darwin',
      sleep: async () => {},
      assertMacNoMount: async () => {},
      scanMacHolders: async () => [{ pid: 4242, name: 'node' }],
      readProcessIdentity: async () => row,
      readOwnChromiumPids: () => new Set()
    })

    caught = undefined
    try {
      await assertHostRecyclePathUnusedWithGrace(checkout, makeContext())
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(WorktreeRecycleHostOccupancyError)
    if (!(caught instanceof WorktreeRecycleHostOccupancyError)) {
      throw new Error('Expected WorktreeRecycleHostOccupancyError')
    }
    expect(caught.data.canTerminate).toBe(true)
    expect(caught.data.approvalToken).toMatch(/^[0-9a-f]{64}$/)
  })

  it('sends zero signals when same-name PID is reused during lsof scan and scans before reading identity', async () => {
    const originalRow = {
      pid: 4242,
      ppid: 99,
      pgid: 4242,
      startedAt: 'microsecond:1700000000:100',
      startResolution: 'microsecond' as const
    }
    const reusedRow = {
      pid: 4242,
      ppid: 99,
      pgid: 4242,
      startedAt: 'microsecond:1700000005:200',
      startResolution: 'microsecond' as const
    }
    const signals: { pid: number; signal: NodeJS.Signals }[] = []
    const trace: string[] = []
    let readRowResult = originalRow
    let terminating = false

    setWorktreeRecycleOccupancyDepsForTest({
      platform: 'darwin',
      sleep: async () => {},
      assertMacNoMount: async () => {},
      scanMacHolders: async () => {
        if (terminating) {
          trace.push('scan')
          // Mutate identity DURING the lsof scan: if readProcessRow ran before scan, it would see originalRow.
          readRowResult = reusedRow
        }
        return [{ pid: 4242, name: 'node' }]
      },
      readProcessIdentity: async () => originalRow,
      readProcessRow: async () => {
        if (terminating) {
          trace.push('readRow')
        }
        return readRowResult
      },
      readOwnChromiumPids: () => new Set(),
      signalProcess: (pid, signal) => {
        trace.push('signal')
        signals.push({ pid, signal })
      }
    })

    const ctx = makeContext()
    let occupancy: WorktreeRecycleHostOccupancy | undefined
    try {
      await assertHostRecyclePathUnusedWithGrace(checkout, ctx)
    } catch (error) {
      if (error instanceof WorktreeRecycleHostOccupancyError) {
        occupancy = error.data
      }
    }
    expect(occupancy?.approvalToken).toBeTruthy()

    terminating = true
    await terminateHostRecycleOccupyingProcesses(ctx, {
      token: occupancy!.approvalToken!,
      processes: [{ pid: 4242, name: 'node' }]
    })
    expect(trace).toEqual(['scan', 'readRow'])
    expect(signals).toEqual([])
  })

  it('re-scans occupancy per PID before both SIGTERM and SIGKILL so a released sibling receives zero signals', async () => {
    const rowA = {
      pid: 7001,
      ppid: 99,
      pgid: 7001,
      startedAt: 'microsecond:1700000000:1',
      startResolution: 'microsecond' as const
    }
    const rowB = {
      pid: 7002,
      ppid: 99,
      pgid: 7002,
      startedAt: 'microsecond:1700000000:2',
      startResolution: 'microsecond' as const
    }
    const rows = new Map([
      [7001, rowA],
      [7002, rowB]
    ])

    // Case 1: Signaling A with SIGTERM causes B to release immediately -> B receives zero SIGTERM/SIGKILL.
    {
      let liveHolders = [
        { pid: 7001, name: 'dotnet' },
        { pid: 7002, name: 'node' }
      ]
      const signals: { pid: number; signal: NodeJS.Signals }[] = []
      let fakeNow = 100_000
      setWorktreeRecycleOccupancyDepsForTest({
        platform: 'darwin',
        now: () => fakeNow,
        sleep: async (ms) => {
          fakeNow += ms
        },
        assertMacNoMount: async () => {},
        scanMacHolders: async () => [...liveHolders],
        readProcessIdentity: async (pid) => rows.get(pid) ?? 'absent',
        readProcessRow: async (pid) => rows.get(pid) ?? null,
        readOwnChromiumPids: () => new Set(),
        signalProcess: (pid, signal) => {
          signals.push({ pid, signal })
          if (pid === 7001 && signal === 'SIGTERM') {
            liveHolders = []
          }
        }
      })

      const ctx = makeContext()
      let occupancy: WorktreeRecycleHostOccupancy | undefined
      try {
        await assertHostRecyclePathUnusedWithGrace(checkout, ctx)
      } catch (error) {
        if (error instanceof WorktreeRecycleHostOccupancyError) {
          occupancy = error.data
        }
      }
      await terminateHostRecycleOccupyingProcesses(ctx, {
        token: occupancy!.approvalToken!,
        processes: occupancy!.processes
      })
      expect(signals).toEqual([{ pid: 7001, signal: 'SIGTERM' }])
    }

    // Case 2: Both A and B ignore SIGTERM; when A receives SIGKILL, B releases immediately -> B receives zero SIGKILL.
    {
      let liveHolders = [
        { pid: 7001, name: 'dotnet' },
        { pid: 7002, name: 'node' }
      ]
      const signals: { pid: number; signal: NodeJS.Signals }[] = []
      let fakeNow = 200_000
      setWorktreeRecycleOccupancyDepsForTest({
        platform: 'darwin',
        now: () => fakeNow,
        sleep: async (ms) => {
          fakeNow += ms
        },
        assertMacNoMount: async () => {},
        scanMacHolders: async () => [...liveHolders],
        readProcessIdentity: async (pid) => rows.get(pid) ?? 'absent',
        readProcessRow: async (pid) => rows.get(pid) ?? null,
        readOwnChromiumPids: () => new Set(),
        signalProcess: (pid, signal) => {
          signals.push({ pid, signal })
          if (pid === 7001 && signal === 'SIGKILL') {
            liveHolders = []
          }
        }
      })

      const ctx = makeContext()
      let occupancy: WorktreeRecycleHostOccupancy | undefined
      try {
        await assertHostRecyclePathUnusedWithGrace(checkout, ctx)
      } catch (error) {
        if (error instanceof WorktreeRecycleHostOccupancyError) {
          occupancy = error.data
        }
      }
      await terminateHostRecycleOccupyingProcesses(ctx, {
        token: occupancy!.approvalToken!,
        processes: occupancy!.processes
      })
      expect(signals).toEqual([
        { pid: 7001, signal: 'SIGTERM' },
        { pid: 7002, signal: 'SIGTERM' },
        { pid: 7001, signal: 'SIGKILL' }
      ])
    }
  })

  it('sends zero signals under second-resolution ambiguity before signal', async () => {
    const nowMs = Date.parse('2026-12-17T10:00:05.400Z')
    const sameSecondRow = {
      pid: 5252,
      ppid: 99,
      pgid: 5252,
      startedAt: '2026-12-17T10:00:05.000Z',
      startResolution: 'second' as const
    }
    const signals: { pid: number; signal: NodeJS.Signals }[] = []
    let currentNow = nowMs + 2_000

    setWorktreeRecycleOccupancyDepsForTest({
      platform: 'darwin',
      now: () => currentNow,
      sleep: async () => {},
      assertMacNoMount: async () => {},
      scanMacHolders: async () => [{ pid: 5252, name: 'dotnet' }],
      readProcessIdentity: async () => sameSecondRow,
      readProcessRow: async () => sameSecondRow,
      readOwnChromiumPids: () => new Set(),
      signalProcess: (pid, signal) => {
        signals.push({ pid, signal })
      }
    })

    const ctx = makeContext()
    let occupancy: WorktreeRecycleHostOccupancy | undefined
    try {
      await assertHostRecyclePathUnusedWithGrace(checkout, ctx)
    } catch (error) {
      if (error instanceof WorktreeRecycleHostOccupancyError) {
        occupancy = error.data
      }
    }
    expect(occupancy?.approvalToken).toBeTruthy()

    // Clock inside the same second makes second-resolution identity ambiguous -> zero signals.
    currentNow = nowMs
    await terminateHostRecycleOccupyingProcesses(ctx, {
      token: occupancy!.approvalToken!,
      processes: [{ pid: 5252, name: 'dotnet' }]
    })
    expect(signals).toEqual([])
  })

  it('rejects token replay, instance mismatch, and rule hash mismatch with zero signals', async () => {
    const row = {
      pid: 6161,
      ppid: 99,
      pgid: 6161,
      startedAt: 'microsecond:1700000000:555',
      startResolution: 'microsecond' as const
    }
    const signals: { pid: number; signal: NodeJS.Signals }[] = []
    setWorktreeRecycleOccupancyDepsForTest({
      platform: 'darwin',
      sleep: async () => {},
      assertMacNoMount: async () => {},
      scanMacHolders: async () => [{ pid: 6161, name: 'dotnet' }],
      readProcessIdentity: async () => row,
      readProcessRow: async () => row,
      readOwnChromiumPids: () => new Set(),
      signalProcess: (pid, signal) => {
        signals.push({ pid, signal })
      }
    })

    const ctx = makeContext()
    const mint = async (): Promise<string> => {
      try {
        await assertHostRecyclePathUnusedWithGrace(checkout, ctx)
        throw new Error('expected occupancy refusal')
      } catch (error) {
        if (!(error instanceof WorktreeRecycleHostOccupancyError)) {
          throw error
        }
        return error.data.approvalToken!
      }
    }

    const tokenForInstanceCheck = await mint()
    await expect(
      terminateHostRecycleOccupyingProcesses(makeContext({ expectedInstanceId: 'inst-other' }), {
        token: tokenForInstanceCheck,
        processes: [{ pid: 6161, name: 'dotnet' }]
      })
    ).rejects.toThrow('does not match')
    // Consumed on first failed attempt -> replay fails too.
    await expect(
      terminateHostRecycleOccupyingProcesses(ctx, {
        token: tokenForInstanceCheck,
        processes: [{ pid: 6161, name: 'dotnet' }]
      })
    ).rejects.toThrow('expired or was already used')

    const tokenForRuleCheck = await mint()
    await expect(
      terminateHostRecycleOccupyingProcesses(makeContext({ expectedRuleHash: 'b'.repeat(64) }), {
        token: tokenForRuleCheck,
        processes: [{ pid: 6161, name: 'dotnet' }]
      })
    ).rejects.toThrow('does not match')
    expect(signals).toEqual([])
  })
})

describe.skipIf(process.platform !== 'darwin')(
  'OrcaRuntimeService.recycleManagedWorktree real macOS occupancy & termination flow',
  () => {
    let fixture: string
    let repoPath: string
    let workspacesRoot: string
    let profileDir: string
    let store: Store
    let runtime: OrcaRuntimeService
    let repoId: string
    let ruleHash: string

    beforeEach(async () => {
      vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', '1')
      clearWorktreeRecycleOccupancyApprovalsForTest()
      fixture = await mkdtemp(join(await realpath(tmpdir()), 'orca-recycle-runtime-'))
      repoPath = join(fixture, 'repo')
      workspacesRoot = join(fixture, 'workspaces')
      profileDir = join(fixture, 'profile')
      await mkdir(repoPath)
      await mkdir(workspacesRoot)
      await mkdir(profileDir)
      await recycleGit(repoPath, ['init', '-b', 'main'])
      await recycleGit(repoPath, ['config', 'user.name', 'Recycle Test'])
      await recycleGit(repoPath, ['config', 'user.email', 'recycle@example.test'])
      await writeFile(join(repoPath, '.gitignore'), 'cache/\nTemp/\n')
      await writeFile(join(repoPath, 'main.txt'), 'base\n')
      await recycleGit(repoPath, ['add', '.'])
      await recycleGit(repoPath, ['commit', '-m', 'init'])

      store = createSqliteTestStore(Store, { dataFile: join(profileDir, 'state.json') })
      store.updateSettings({
        nativeWorktreeRecycleEnabled: true,
        workspaceDir: workspacesRoot
      })
      repoId = 'repo-recycle-rt'
      const repo: Repo = {
        id: repoId,
        path: repoPath,
        displayName: 'repo-recycle-rt',
        badgeColor: '#000000',
        addedAt: 1,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        worktreeBaseRef: 'main',
        worktreeRecycle: worktreeRecycleSettings({ enabled: true, idleLimit: 2, ruleScript })
      }
      store.addRepo(repo)
      const resolvedRule = await resolveRecycleRule(repo)
      ruleHash = resolvedRule!.hash
      runtime = new OrcaRuntimeService(store)
      vi.spyOn(runtime.parts.queries, 'listTerminals').mockResolvedValue(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only listTerminals fields read by recycle authorization.
        {
          terminals: [],
          totalCount: 0,
          truncated: false
        } as never
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test spies on protected runtime teardown methods.
      const runtimeInternals = runtime as unknown as {
        acquireFileWatcherRemoval: (
          path: string
        ) => Promise<{ finish: (retired: boolean) => Promise<void> }>
        stopPtysForDestructiveWorktreeRemoval: (worktreeId: string) => Promise<void>
      }
      vi.spyOn(runtimeInternals, 'acquireFileWatcherRemoval').mockResolvedValue({
        finish: async () => {}
      })
      vi.spyOn(runtimeInternals, 'stopPtysForDestructiveWorktreeRemoval').mockResolvedValue(
        undefined
      )
    })

    afterEach(async () => {
      setWorktreeRecycleOccupancyDepsForTest(null)
      vi.unstubAllEnvs()
      await closeTestStores()
      await rm(fixture, { recursive: true, force: true, maxRetries: 3 })
    })

    async function addManagedWorktree(name: string, instanceId: string) {
      const worktreePath = join(workspacesRoot, 'repo-recycle-rt', name)
      await mkdir(join(workspacesRoot, 'repo-recycle-rt'), { recursive: true })
      await recycleGit(repoPath, ['worktree', 'add', '-b', name, worktreePath, 'main'])
      await mkdir(join(worktreePath, 'cache'))
      await mkdir(join(worktreePath, 'Temp'))
      await writeFile(join(worktreePath, 'cache', 'keep.txt'), 'keep')
      await writeFile(join(worktreePath, 'Temp', 'drop.txt'), 'drop')
      const worktreeId = `${repoId}::${worktreePath}`
      const checkoutProof = await captureRecycleCheckoutProof(worktreePath)
      store.setWorktreeMeta(
        hostWorktreeTarget({ id: worktreeId, hostId: LOCAL_EXECUTION_HOST_ID }),
        {
          displayName: name,
          instanceId,
          orcaCreatedAt: 1_700_000_000_000,
          orcaCreationSource: 'desktop',
          recycleCheckoutProof: checkoutProof
        }
      )
      return { worktreeId, worktreePath }
    }

    // Real git worktree + lsof scans + two child process terminations exceed the default 5s unit timeout.
    it('refuses without publishing removal change, kills only approved child, leaves unapproved child alive, then recycles after second approval', async () => {
      const { worktreeId, worktreePath } = await addManagedWorktree('wt-occ', 'inst-occ-1')
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test spies on protected publishWorktreeRemovalChange method.
      const publishSpy = vi.spyOn(runtime as never, 'publishWorktreeRemovalChange' as never)
      const child1 = spawnHoldingChild(worktreePath)
      const child1Ended = once(child1, 'exit')
      let child2: ReturnType<typeof spawnHoldingChild> | undefined
      let child2Ended: Promise<unknown[]> | undefined
      try {
        await waitForReady(child1)
        let firstRefusal: WorktreeRecycleHostOccupancyError | undefined
        try {
          await runtime.recycleManagedWorktree({
            worktreeId,
            expectedInstanceId: 'inst-occ-1',
            expectedRuleHash: ruleHash
          })
        } catch (error) {
          if (error instanceof WorktreeRecycleHostOccupancyError) {
            firstRefusal = error
          }
        }
        expect(firstRefusal).toBeInstanceOf(WorktreeRecycleHostOccupancyError)
        expect(firstRefusal!.data.canTerminate).toBe(true)
        expect(firstRefusal!.data.approvalToken).toMatch(/^[0-9a-f]{64}$/)
        expect(firstRefusal!.data.processes.some((entry) => entry.pid === child1.pid)).toBe(true)
        expect(isPidAlive(child1.pid!)).toBe(true)
        // Early pre-journal occupancy refusal must not broadcast worktree removal change.
        expect(publishSpy).not.toHaveBeenCalled()

        // Spawn a second UNAPPROVED child holding the same workspace before confirming child1.
        child2 = spawnHoldingChild(worktreePath)
        child2Ended = once(child2, 'exit')
        await waitForReady(child2)

        let secondRefusal: WorktreeRecycleHostOccupancyError | undefined
        try {
          await runtime.recycleManagedWorktree({
            worktreeId,
            expectedInstanceId: 'inst-occ-1',
            expectedRuleHash: ruleHash,
            terminateOccupancyApproval: {
              token: firstRefusal!.data.approvalToken!,
              processes: firstRefusal!.data.processes
            }
          })
        } catch (error) {
          if (error instanceof WorktreeRecycleHostOccupancyError) {
            secondRefusal = error
          }
        }
        await child1Ended
        expect(isPidAlive(child1.pid!)).toBe(false)
        // Unapproved child2 must NOT be terminated!
        expect(isPidAlive(child2.pid!)).toBe(true)
        expect(secondRefusal).toBeInstanceOf(WorktreeRecycleHostOccupancyError)
        expect(secondRefusal!.data.canTerminate).toBe(true)
        expect(secondRefusal!.data.approvalToken).not.toBe(firstRefusal!.data.approvalToken)
        expect(secondRefusal!.data.processes.some((entry) => entry.pid === child2!.pid)).toBe(true)

        // Now approve child2 and verify recycling succeeds.
        const result = await runtime.recycleManagedWorktree({
          worktreeId,
          expectedInstanceId: 'inst-occ-1',
          expectedRuleHash: ruleHash,
          terminateOccupancyApproval: {
            token: secondRefusal!.data.approvalToken!,
            processes: secondRefusal!.data.processes
          }
        })
        await child2Ended
        expect(isPidAlive(child2.pid!)).toBe(false)
        expect(result.worktreeId).toBe(worktreeId)
        expect(result.clean).toContain('Temp')
        expect(publishSpy).toHaveBeenCalledWith(repoId)
      } finally {
        if (child1.pid && isPidAlive(child1.pid)) {
          child1.kill('SIGKILL')
          await child1Ended
        }
        if (child2?.pid && isPidAlive(child2.pid)) {
          child2.kill('SIGKILL')
          await child2Ended
        }
      }
    }, 30_000)

    // Real git worktree + lsof scan + multiple pre-termination guard checks exceed the default 5s unit timeout.
    it('sends zero signals when Git conflict, lock, or disabled project fails before termination', async () => {
      const { worktreeId, worktreePath } = await addManagedWorktree('wt-git-guard', 'inst-guard-1')
      const child = spawnHoldingChild(worktreePath)
      const childEnded = once(child, 'exit')
      try {
        await waitForReady(child)
        let refusal: WorktreeRecycleHostOccupancyError | undefined
        try {
          await runtime.recycleManagedWorktree({
            worktreeId,
            expectedInstanceId: 'inst-guard-1',
            expectedRuleHash: ruleHash
          })
        } catch (error) {
          if (error instanceof WorktreeRecycleHostOccupancyError) {
            refusal = error
          }
        }
        expect(refusal?.data.approvalToken).toBeTruthy()

        // Introduce tracked dirty change (Git conflict) before submitting approval.
        await writeFile(join(worktreePath, 'main.txt'), 'dirty\n')
        await expect(
          runtime.recycleManagedWorktree({
            worktreeId,
            expectedInstanceId: 'inst-guard-1',
            expectedRuleHash: ruleHash,
            terminateOccupancyApproval: {
              token: refusal!.data.approvalToken!,
              processes: refusal!.data.processes
            }
          })
        ).rejects.toThrow('Commit or remove tracked changes')
        expect(isPidAlive(child.pid!)).toBe(true)

        // Restore clean tracked file, then disable project recycling via official settings API -> must fail without killing child.
        await writeFile(join(worktreePath, 'main.txt'), 'base\n')
        await runtime.setWorktreeRecycleSettings(
          repoId,
          worktreeRecycleSettings({ enabled: false, idleLimit: 0, ruleScript })
        )
        await expect(
          runtime.recycleManagedWorktree({
            worktreeId,
            expectedInstanceId: 'inst-guard-1',
            expectedRuleHash: ruleHash,
            terminateOccupancyApproval: {
              token: refusal!.data.approvalToken!,
              processes: refusal!.data.processes
            }
          })
        ).rejects.toThrow('disabled')
        expect(isPidAlive(child.pid!)).toBe(true)

        // Re-enable project recycling, then lock the worktree -> must fail without killing child.
        await runtime.setWorktreeRecycleSettings(
          repoId,
          worktreeRecycleSettings({ enabled: true, idleLimit: 2, ruleScript })
        )
        await recycleGit(repoPath, ['worktree', 'lock', '--reason', 'manual-lock', worktreePath])
        await expect(
          runtime.recycleManagedWorktree({
            worktreeId,
            expectedInstanceId: 'inst-guard-1',
            expectedRuleHash: ruleHash,
            terminateOccupancyApproval: {
              token: refusal!.data.approvalToken!,
              processes: refusal!.data.processes
            }
          })
        ).rejects.toThrow('unlocked worktree')
        expect(isPidAlive(child.pid!)).toBe(true)
      } finally {
        if (child.pid && isPidAlive(child.pid)) {
          child.kill('SIGKILL')
          await childEnded
        }
      }
    }, 25_000)

    // Real git worktree + lsof scans + child SIGTERM dirty-on-exit hook exceed the default 5s unit timeout.
    it('re-checks Git state before minting a second occupancy token when a terminated process dirties tracked files while another process occupies the workspace', async () => {
      const { worktreeId, worktreePath } = await addManagedWorktree('wt-dirty-exit', 'inst-dirty-1')
      // Child 1 writes a dirty tracked file on SIGTERM before exiting.
      const child1 = spawnProcess({
        program: process.execPath,
        args: [
          '-e',
          'const fs = require("node:fs"); process.on("SIGTERM", () => { fs.writeFileSync("main.txt", "dirty-on-exit\\n"); process.exit(0); }); process.stdout.write("ready\\n"); setInterval(() => {}, 1000)'
        ],
        cwd: worktreePath
      })
      const child1Ended = once(child1, 'exit')
      let child2: ReturnType<typeof spawnHoldingChild> | undefined
      let child2Ended: Promise<unknown[]> | undefined
      try {
        await waitForReady(child1)
        let firstRefusal: WorktreeRecycleHostOccupancyError | undefined
        try {
          await runtime.recycleManagedWorktree({
            worktreeId,
            expectedInstanceId: 'inst-dirty-1',
            expectedRuleHash: ruleHash
          })
        } catch (error) {
          if (error instanceof WorktreeRecycleHostOccupancyError) {
            firstRefusal = error
          }
        }
        expect(firstRefusal).toBeInstanceOf(WorktreeRecycleHostOccupancyError)
        expect(firstRefusal?.data.approvalToken).toBeTruthy()

        // Spawn unapproved child 2 holding the same workspace before submitting approval for child 1.
        child2 = spawnHoldingChild(worktreePath)
        child2Ended = once(child2, 'exit')
        await waitForReady(child2)

        let postTerminationError: unknown
        try {
          await runtime.recycleManagedWorktree({
            worktreeId,
            expectedInstanceId: 'inst-dirty-1',
            expectedRuleHash: ruleHash,
            terminateOccupancyApproval: {
              token: firstRefusal!.data.approvalToken!,
              processes: firstRefusal!.data.processes
            }
          })
        } catch (error) {
          postTerminationError = error
        }
        await child1Ended
        expect(isPidAlive(child1.pid!)).toBe(false)
        expect(isPidAlive(child2.pid!)).toBe(true)
        // Must fail with the Git dirty error rather than minting a second occupancy approval token.
        expect(postTerminationError).not.toBeInstanceOf(WorktreeRecycleHostOccupancyError)
        expect(postTerminationError instanceof Error ? postTerminationError.message : '').toContain(
          'Commit or remove tracked changes'
        )
      } finally {
        if (child1.pid && isPidAlive(child1.pid)) {
          child1.kill('SIGKILL')
          await child1Ended
        }
        if (child2?.pid && isPidAlive(child2.pid)) {
          child2.kill('SIGKILL')
          await child2Ended
        }
      }
    }, 30_000)
  }
)
