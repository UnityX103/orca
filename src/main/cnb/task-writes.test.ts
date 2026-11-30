import { expect, it, vi } from 'vitest'
import { writeCnbPull } from './task-writes'

it('sends the CNB squash title separately from the commit description', async () => {
  vi.stubEnv('ORCA_CNB_TOKEN', 'test-token')
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    if (url.pathname !== '/example/repo/-/pulls/42/merge' || init.method !== 'PUT') {
      return new Response(null, { status: 404 })
    }
    const body = JSON.parse(String(init.body))
    if (!body.commit_title?.trim()) {
      return Response.json({ errmsg: 'commit_title is required' })
    }
    return Response.json({
      merged:
        body.merge_style === 'squash' &&
        body.commit_title === '修复反馈面板' &&
        body.commit_message === 'Preserve selected labels.'
    })
  })

  try {
    expect(
      await writeCnbPull('example/repo', 42, {
        action: 'merge',
        style: 'squash',
        title: ' 修复反馈面板 ',
        message: 'Preserve selected labels.'
      })
    ).toEqual({ ok: true })
  } finally {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  }
})
