import { describe, expect, it } from 'vitest'
import { SIDEBAR_INPUTS_PAGE_MIN_BYTES } from '../../../../shared/sidebar-list/feed/sidebar-inputs-feed-contract'
import { deviceAccessPolicyFingerprint } from '../../../../shared/remote-runtime/pairing/device-access-policy'
import { SidebarInputsFeedPool } from './sidebar-inputs-feed-pool'
import type { SidebarInputsFeedDomain } from './sidebar-inputs-feed'
import { RuntimeRpcStagedReplies } from '../../rpc/server/runtime-rpc-staged-replies'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

function makeTestDomains(): SidebarInputsFeedDomain[] {
  // Large payload (> 16 KiB) to force multi-page batching and parts splitting.
  const largeBlob = 'x'.repeat(2_200)
  const workspaces: Record<string, unknown> = {}
  for (let i = 0; i < 12; i++) {
    workspaces[`repo-local::wt-${i}`] = {
      worktreeId: `repo-local::wt-${i}`,
      repoId: 'repo-local',
      executionHostId: 'local',
      blob: largeBlob
    }
  }
  // Include an oversized local entity (> 16 KiB) to also exercise `parts` splitting across pages.
  workspaces['repo-local::wt-oversized'] = {
    worktreeId: 'repo-local::wt-oversized',
    repoId: 'repo-local',
    executionHostId: 'local',
    blob: 'z'.repeat(20_000)
  }
  workspaces['repo-ssh::wt-secret'] = {
    worktreeId: 'repo-ssh::wt-secret',
    repoId: 'repo-ssh',
    executionHostId: 'ssh:box-1',
    blob: 's'.repeat(20_000)
  }
  return [
    {
      name: 'workspaces',
      read: () => workspaces,
      watch: () => () => {}
    },
    {
      name: 'pairedServerHosts',
      read: () => ({
        'runtime:wsl-own': { host: { hostId: 'runtime:wsl-own', wsl: { distro: 'Ubuntu' } } },
        'runtime:remote-mac': { host: { hostId: 'runtime:remote-mac' } }
      }),
      watch: () => () => {}
    }
  ]
}

describe('SidebarInputsFeedPool generation-bound pagination and staged reply invalidation', () => {
  it('filters complete entities before pagination and isolates pageTokens across concurrent policy buckets', async () => {
    const store = {
      getRepos: () => [
        { id: 'repo-local', executionHostId: 'local', connectionId: null },
        { id: 'repo-ssh', executionHostId: 'ssh:box-1', connectionId: 'box-1' }
      ],
      getFolderWorkspaces: () => [],
      getProjectHostSetups: () => [],
      getProjects: () => []
    }
    const pool = new SidebarInputsFeedPool(
      makeTestDomains,
      () => {},
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RuntimeStore test double.
      () => store as unknown as RuntimeStore
    )

    const defaultBucket = pool.forPolicy(undefined)
    const excludedBucket = pool.forPolicy(
      { excludeRemoteHosts: true },
      { listOwnWslEnvironmentIds: async () => ['wsl-own'] }
    )

    expect(defaultBucket.feed.generation).not.toBe(excludedBucket.feed.generation)
    defaultBucket.feed.acquire('conn-default')
    excludedBucket.feed.acquire('conn-excluded')

    // Same starting point, same revision, same 16 KiB maxBytes across both buckets.
    const defaultPage1 = await defaultBucket.feed.read({ maxBytes: SIDEBAR_INPUTS_PAGE_MIN_BYTES })
    const excludedPage1 = await excludedBucket.feed.read({
      maxBytes: SIDEBAR_INPUTS_PAGE_MIN_BYTES
    })

    expect(defaultPage1.kind).toBe('snapshot')
    expect(excludedPage1.kind).toBe('snapshot')
    expect(defaultPage1.next).not.toBeNull()
    expect(excludedPage1.next).not.toBeNull()
    expect(defaultPage1.next).not.toBe(excludedPage1.next)
    expect(defaultPage1.next?.startsWith(`${defaultBucket.feed.generation}:`)).toBe(true)
    expect(excludedPage1.next?.startsWith(`${excludedBucket.feed.generation}:`)).toBe(true)

    // Reading across policy buckets with each other's pageToken MUST return reset.
    const crossReadA = await excludedBucket.feed.read({
      maxBytes: SIDEBAR_INPUTS_PAGE_MIN_BYTES,
      pageToken: defaultPage1.next!
    })
    expect(crossReadA.kind).toBe('reset')
    const crossReadB = await defaultBucket.feed.read({
      maxBytes: SIDEBAR_INPUTS_PAGE_MIN_BYTES,
      pageToken: excludedPage1.next!
    })
    expect(crossReadB.kind).toBe('reset')

    // Drain all pages of excludedBucket and assert zero SSH / remote entities leaked and parts reassemble cleanly.
    const excludedKeys = new Set<string>()
    const excludedParts = new Map<string, string>()
    const excludedHostKeys = new Set<string>()
    let page = excludedPage1
    while (true) {
      for (const k of Object.keys(page.domains.workspaces?.upserts ?? {})) {
        excludedKeys.add(k)
      }
      for (const [k, piece] of Object.entries(page.domains.workspaces?.parts ?? {})) {
        excludedParts.set(k, (excludedParts.get(k) ?? '') + piece)
      }
      for (const k of Object.keys(page.domains.pairedServerHosts?.upserts ?? {})) {
        excludedHostKeys.add(k)
      }
      if (!page.next) {
        break
      }
      page = await excludedBucket.feed.read({
        maxBytes: SIDEBAR_INPUTS_PAGE_MIN_BYTES,
        pageToken: page.next
      })
      expect(page.kind).toBe('snapshot')
    }
    expect(excludedKeys.has('repo-ssh::wt-secret')).toBe(false)
    expect(excludedParts.has('repo-ssh::wt-secret')).toBe(false)
    expect(excludedKeys.size).toBe(12)
    expect(excludedParts.has('repo-local::wt-oversized')).toBe(true)
    expect(JSON.parse(excludedParts.get('repo-local::wt-oversized')!)).toMatchObject({
      worktreeId: 'repo-local::wt-oversized',
      executionHostId: 'local'
    })
    expect([...excludedHostKeys]).toEqual(['runtime:wsl-own'])

    // Cross-generation cursor falls back to full snapshot.
    const crossGenCursor = await excludedBucket.feed.read({
      maxBytes: SIDEBAR_INPUTS_PAGE_MIN_BYTES,
      generation: defaultPage1.generation,
      cursor: defaultPage1.revision
    })
    expect(crossGenCursor.kind).toBe('snapshot')
    expect(crossGenCursor.generation).toBe(excludedBucket.feed.generation)

    defaultBucket.release('conn-default')
    excludedBucket.release('conn-excluded')
  })

  it('invalidates staged replies via dropDevice and policy fingerprint mismatch on policy change', () => {
    let excludeRemote = false
    const staged = new RuntimeRpcStagedReplies(
      () => 'rt-1',
      () => deviceAccessPolicyFingerprint(excludeRemote ? { excludeRemoteHosts: true } : undefined)
    )

    // 1. Fingerprint mismatch invalidates even without dropDevice
    const handle1 = staged.stage('dev-1', 'x'.repeat(200_000), 200_000)
    expect(handle1).not.toBeNull()
    expect(staged.read('dev-1', handle1!.replyId, 0)).not.toBeNull()

    excludeRemote = true
    expect(staged.read('dev-1', handle1!.replyId, 100_000)).toBeNull()

    // 2. dropDevice clears all replies for that device and answerRead returns not_found
    const handle2 = staged.stage('dev-1', 'y'.repeat(100_000), 100_000)
    expect(handle2).not.toBeNull()
    staged.dropDevice('dev-1')
    const replies: { ok: boolean; error?: { code: string } }[] = []
    staged.answerRead(
      {
        id: 'r-1',
        authToken: '',
        method: 'rpc.readStagedReply',
        params: { replyId: handle2!.replyId, offset: 0 }
      },
      'dev-1',
      (raw) => replies.push(JSON.parse(raw))
    )
    expect(replies[0]?.ok).toBe(false)
    expect(replies[0]?.error?.code).toBe('not_found')
  })

  it('keeps allowed local host-qualified entities and same-ID cross-host local repos under combined policy', async () => {
    const store = {
      getRepos: () => [
        {
          id: 'repo-shared',
          path: '/Users/me/shared',
          executionHostId: 'local',
          connectionId: null
        },
        {
          id: 'repo-shared',
          path: '/srv/shared',
          executionHostId: 'ssh:prod',
          connectionId: 'prod'
        }
      ],
      getFolderWorkspaces: () => [
        {
          id: 'folder-bot',
          name: 'Bot Home',
          folderPath: '/Users/me/bot',
          executionHostId: 'local'
        }
      ],
      getProjectGroups: () => [],
      getProjectHostSetups: () => [],
      getProjects: () => []
    }
    const visibilityRuntime = {
      bots: { list: () => [] },
      readAgentWorkspaceSet: async (botId: string) =>
        botId === 'bot-1'
          ? {
              keys: new Set(['worktree:repo-shared::/Users/me/shared/wt-1', 'folder:folder-bot']),
              repoIds: new Set(['repo-shared']),
              groupIds: new Set()
            }
          : null
    }
    const domains = (): SidebarInputsFeedDomain[] => [
      {
        name: 'workspaces',
        read: () => ({
          'local|repo-shared::/Users/me/shared/wt-1': {
            worktreeId: 'repo-shared::/Users/me/shared/wt-1',
            repoId: 'repo-shared',
            executionHostId: 'local'
          },
          'local|folder:folder-bot': {
            worktreeId: 'folder:folder-bot',
            executionHostId: 'local'
          },
          'ssh:prod|repo-shared::/srv/shared/wt-1': {
            worktreeId: 'repo-shared::/srv/shared/wt-1',
            repoId: 'repo-shared',
            executionHostId: 'ssh:prod'
          }
        }),
        watch: () => () => {}
      },
      {
        name: 'activity',
        read: () => ({
          'local|repo-shared::/Users/me/shared/wt-1': { running: 1 },
          'ssh:prod|repo-shared::/srv/shared/wt-1': { running: 2 }
        }),
        watch: () => () => {}
      },
      {
        name: 'repoIcons',
        read: () => ({
          'local|repo-shared': 'hash-local',
          'ssh:prod|repo-shared': 'hash-ssh'
        }),
        watch: () => () => {}
      }
    ]
    const pool = new SidebarInputsFeedPool(
      domains,
      () => {},
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RuntimeStore test double.
      () => store as unknown as RuntimeStore,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the unit under test.
      visibilityRuntime as never
    )
    const combined = pool.forPolicy({
      excludeRemoteHosts: true,
      visibility: { mode: 'restricted', allowedBotIds: ['bot-1'] }
    })
    combined.feed.acquire('conn-combined')
    const page = await combined.feed.read({ maxBytes: SIDEBAR_INPUTS_PAGE_MIN_BYTES })
    expect(page.kind).toBe('snapshot')
    expect(Object.keys(page.domains.workspaces?.upserts ?? {}).sort()).toEqual([
      'local|folder:folder-bot',
      'local|repo-shared::/Users/me/shared/wt-1'
    ])
    expect(Object.keys(page.domains.activity?.upserts ?? {})).toEqual([
      'local|repo-shared::/Users/me/shared/wt-1'
    ])
    expect(page.domains.repoIcons?.upserts).toEqual({
      'local|repo-shared': 'hash-local'
    })
    combined.release('conn-combined')
  })
})
