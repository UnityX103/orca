import type { ProjectSecretCheckEntry } from '../../../../../../shared/project/secrets/project-secret-types'

type SecretReadinessState = {
  unsupported?: boolean
  scope: { key: string }
  request: object | null
  byName: Record<string, ProjectSecretCheckEntry>
  checking: boolean
  error: string | null
}

export function emptyReadiness(key: string): SecretReadinessState {
  return { scope: { key }, request: null, byName: {}, checking: false, error: null }
}
