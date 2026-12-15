import { z } from 'zod'
import { cnbRequest, discardCnbBody } from './request'
import { cnbRepositoryPath } from './repository-ref'
import { credential, issueWebUrl, numberField } from './task-schema'

export type CnbCreateIssueResult =
  | { ok: true; number?: number; url?: string }
  | { ok: false; reason: string }

export async function createCnbIssue(
  repository: string,
  payload: { title: string; body?: string; labels?: string[]; assignees?: string[] }
): Promise<CnbCreateIssueResult> {
  const token = await credential()
  if (!token) {
    return { ok: false, reason: 'not-connected' }
  }
  const base = `${cnbRepositoryPath(repository)}/issues`
  try {
    const response = await cnbRequest(base, token, undefined, {
      method: 'POST',
      body: {
        title: payload.title,
        ...(payload.body ? { body: payload.body } : {}),
        ...(payload.labels && payload.labels.length > 0 ? { labels: payload.labels } : {}),
        ...(payload.assignees && payload.assignees.length > 0
          ? { assignees: payload.assignees }
          : {})
      }
    })
    if (!response.ok) {
      await discardCnbBody(response)
      return { ok: false, reason: `HTTP ${response.status}` }
    }
    const parsed = z
      .object({ number: numberField.optional() })
      .safeParse(await response.json().catch(() => null))
    const number = parsed.success ? parsed.data.number : undefined
    return {
      ok: true,
      ...(number !== undefined ? { number, url: issueWebUrl(repository, number) } : {})
    }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'Request failed.' }
  }
}
