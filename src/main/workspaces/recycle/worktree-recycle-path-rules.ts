const MAX_RULES = 256
const MAX_PATH_LENGTH = 1024
// eslint-disable-next-line no-control-regex -- These names are unsafe on host filesystems.
const UNSAFE_SEGMENT = /[\\/:<>"|?\u0000-\u001f\u007f\ufffd]|[. ]$/u
const WINDOWS_DEVICE =
  /^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?:\.|$)/iu
const GIT_ADMIN = /^(?:\.git|git~[1-9]|\.git~[1-9])$/iu

export type RecycleManifest = WorktreeRecyclePaths & { declared?: boolean }
export function folded(path: string): string {
  return path.normalize('NFC').toLowerCase()
}

export function safeSegments(path: string): boolean {
  return (
    path.length <= MAX_PATH_LENGTH &&
    path
      .split('/')
      .every(
        (segment) =>
          segment &&
          !UNSAFE_SEGMENT.test(segment) &&
          !WINDOWS_DEVICE.test(segment) &&
          !GIT_ADMIN.test(segment)
      )
  )
}

export function matches(rule: string, path: string): boolean {
  const [prefix, suffix] = rule.split('*')
  return suffix === undefined
    ? path === rule
    : !path.includes('/') &&
        path.length >= prefix.length + suffix.length &&
        path.startsWith(prefix) &&
        path.endsWith(suffix)
}

function overlaps(left: string, right: string): boolean {
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`)
}

export function parseRecycleManifest(stdout: string): RecycleManifest {
  const raw: unknown = JSON.parse(stdout)
  return foldManifest(validateManifest(raw, false))
}

export function parseDeclaredRecyclePaths(raw: unknown): WorktreeRecyclePaths {
  return validateManifest(raw, true)
}

export function foldManifest(paths: WorktreeRecyclePaths): WorktreeRecyclePaths {
  return { keep: paths.keep.map(folded), clean: paths.clean.map(folded) }
}

function validateManifest(raw: unknown, declared: boolean): WorktreeRecyclePaths {
  if (
    typeof raw !== 'object' ||
    raw === null ||
    !('keep' in raw) ||
    !('clean' in raw) ||
    Object.keys(raw).length !== 2
  ) {
    throw new Error('The recycle manifest must contain keep and clean arrays.')
  }
  const readList = (key: 'keep' | 'clean') => {
    const value: unknown = raw[key]
    if (!Array.isArray(value) || value.length > MAX_RULES) {
      throw new Error('The recycle manifest requires bounded keep and clean arrays.')
    }
    return value.map((rule: unknown) => {
      if (
        typeof rule !== 'string' ||
        !safeSegments(rule) ||
        (rule.includes('*') &&
          (declared || key === 'keep' || rule.includes('/') || rule.split('*').length !== 2)) ||
        matches(folded(rule), '.git')
      ) {
        throw new Error(`Unsafe recycle manifest path: ${String(rule).slice(0, 100)}`)
      }
      return rule
    })
  }
  const paths = { keep: readList('keep'), clean: readList('clean') }
  const { keep, clean } = foldManifest(paths)
  const exact = [...keep, ...clean.filter((rule) => !rule.includes('*'))]
  if (
    exact.some((left, i) => exact.slice(i + 1).some((right) => overlaps(left, right))) ||
    clean.some(
      (rule) => rule.includes('*') && exact.some((path) => matches(rule, path.split('/')[0]))
    )
  ) {
    throw new Error('Recycle manifest paths overlap.')
  }
  return paths
}

export function trackedPaths(groups: readonly (readonly string[])[], manifest: RecycleManifest) {
  const tracked = new Set<string>()
  const directories = new Set<string>()
  for (const paths of groups) {
    const spellings = new Map<string, string>()
    for (const path of paths) {
      const key = folded(path)
      if (!safeSegments(path) || path.includes('*')) {
        throw new Error(`Unsafe Git path for recycle: ${path}`)
      }
      tracked.add(key)
      const segments = path.split('/')
      let prefix = ''
      for (const [index, segment] of segments.entries()) {
        prefix = prefix ? `${prefix}/${segment}` : segment
        const prefixKey = folded(prefix)
        const prior = spellings.get(prefixKey)
        if (prior && prior !== prefix) {
          throw new Error(`Git has case or Unicode collisions at ${prefix}.`)
        }
        spellings.set(prefixKey, prefix)
        if (index < segments.length - 1) {
          directories.add(prefixKey)
        }
      }
    }
  }
  for (const rule of [...manifest.keep, ...manifest.clean]) {
    if (
      directories.has(rule) ||
      (rule.includes('*') && [...directories].some((dir) => matches(rule, dir)))
    ) {
      throw new Error(`Recycle rule intersects a Git directory: ${rule}`)
    }
    if ([...tracked].some((path) => matches(rule, path) || rule.startsWith(`${path}/`))) {
      throw new Error(`Recycle rule intersects a tracked path: ${rule}`)
    }
  }
  return { tracked, directories }
}
import type { WorktreeRecyclePaths } from '../../../shared/worktree/recycle/worktree-recycle-types'
