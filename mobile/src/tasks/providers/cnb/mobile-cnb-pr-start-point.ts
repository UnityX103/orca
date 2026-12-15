import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { HostedStartPoint } from '../../mobile-tasks-project-workspace-types'
import type { CnbWorkItem } from '../../mobile-tasks-provider-detail-types'
import { cnbPrBaseResolve } from './mobile-cnb-operations'

export async function resolveCnbHostedStartPoint(
  client: RpcClient,
  source: Pick<CnbWorkItem, 'repoId' | 'number' | 'branchName' | 'baseRefName'>
): Promise<HostedStartPoint> {
  const reply = await cnbPrBaseResolve.request(
    client,
    {
      repo: `id:${source.repoId}`,
      prNumber: source.number,
      ...(source.branchName ? { headRefName: source.branchName } : {}),
      ...(source.baseRefName ? { baseRefName: source.baseRefName } : {})
    },
    { timeoutMs: 30_000 }
  )
  const result = cnbPrBaseResolve.interpret(reply)
  if ('error' in result) {
    throw new Error(result.error)
  }
  return result
}
