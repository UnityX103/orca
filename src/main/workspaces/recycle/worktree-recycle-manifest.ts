import { lstat, realpath, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { openDirectory } from '../../../shared/open-directory'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import {
  removeHostEmptyDirectory,
  removeHostTree,
  toHostFilesystemPath
} from '../../filesystem/host-tree-removal'
import type { readRecycleGitPaths } from './worktree-recycle-git'

import {
  folded,
  safeSegments,
  matches,
  trackedPaths,
  type RecycleManifest
} from './worktree-recycle-path-rules'

const MAX_WALK_ENTRIES = 500_000
const MAX_WALK_DEPTH = 128
const WALK_YIELD_INTERVAL = 256

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

type ClassifiedPath = { path: string; identity: string; linked: boolean; target?: string }
export type RecyclePlan = {
  keep: ClassifiedPath[]
  clean: ClassifiedPath[]
  emptyDirs: ClassifiedPath[]
}

type AuditScope = {
  worktreePath: string
  repoPath: string
  managedLinks: readonly string[]
}

function fileIdentity(entry: { dev: bigint; ino: bigint; birthtimeNs: bigint }): string {
  if (entry.ino === 0n) {
    throw new Error('The filesystem did not report an entry identity.')
  }
  return `${entry.dev}:${entry.ino}:${entry.birthtimeNs}`
}

async function inspectPath(
  root: string,
  relativePath: string,
  device: bigint,
  managedLinkTarget?: string
): Promise<ClassifiedPath> {
  const path = join(root, relativePath)
  const physical = toHostFilesystemPath(path)
  const info = await lstat(physical, { bigint: true })
  if (info.isSymbolicLink() && managedLinkTarget) {
    const [actual, expected] = await Promise.all([realpath(physical), realpath(managedLinkTarget)])
    if (areWorktreePathsEqual(actual, expected)) {
      return { path: relativePath, identity: fileIdentity(info), linked: true, target: expected }
    }
  }
  if (
    (!info.isDirectory() && !info.isFile()) ||
    info.dev !== device ||
    !areWorktreePathsEqual(await realpath(physical), path)
  ) {
    throw new Error(`Recycle path crosses a filesystem boundary: ${relativePath}`)
  }
  return { path: relativePath, identity: fileIdentity(info), linked: false }
}

function walkBudget() {
  let remaining = MAX_WALK_ENTRIES
  let visited = 0
  return async (depth: number): Promise<void> => {
    if (depth > MAX_WALK_DEPTH || --remaining < 0) {
      throw new Error('The recycle path inspection exceeded its safety budget.')
    }
    if (++visited % WALK_YIELD_INTERVAL === 0) {
      await yieldEventLoop()
    }
  }
}

async function inspectDeclaredTree(
  root: string,
  tree: string,
  device: bigint,
  spend: ReturnType<typeof walkBudget>,
  depth = 0
): Promise<void> {
  const diskPath = toHostFilesystemPath(join(root, tree))
  if (!(await lstat(diskPath)).isDirectory()) {
    return
  }
  const siblings = new Set<string>()
  for await (const entry of await openDirectory(diskPath)) {
    await spend(depth)
    const key = folded(entry.name)
    if (!safeSegments(entry.name) || entry.name.includes('*') || siblings.has(key)) {
      throw new Error(`Unsafe or ambiguous entry in recycle directory: ${join(tree, entry.name)}`)
    }
    siblings.add(key)
    const child = `${tree}/${entry.name}`
    await inspectPath(root, child, device)
    if (entry.isDirectory()) {
      await inspectDeclaredTree(root, child, device, spend, depth + 1)
    }
  }
}

async function inspectPureEmptyDirectory(
  root: string,
  tree: string,
  device: bigint,
  spend: ReturnType<typeof walkBudget>,
  depth: number
): Promise<ClassifiedPath[] | null> {
  const self = await inspectPath(root, tree, device)
  const diskPath = toHostFilesystemPath(join(root, tree))
  if (!(await lstat(diskPath)).isDirectory()) {
    return null
  }
  const collected: ClassifiedPath[] = []
  const siblings = new Set<string>()
  for await (const entry of await openDirectory(diskPath)) {
    await spend(depth)
    const key = folded(entry.name)
    if (!safeSegments(entry.name) || entry.name.includes('*') || siblings.has(key)) {
      throw new Error(`Unsafe or ambiguous entry in recycle directory: ${join(tree, entry.name)}`)
    }
    siblings.add(key)
    if (!entry.isDirectory()) {
      return null
    }
    const child = `${tree}/${entry.name}`
    const nested = await inspectPureEmptyDirectory(root, child, device, spend, depth + 1)
    if (!nested) {
      return null
    }
    collected.push(...nested)
  }
  // Post-order so removal rmdirs children before their parent.
  collected.push(self)
  return collected
}

export async function buildRecyclePlan(
  scope: AuditScope,
  manifest: RecycleManifest,
  gitPaths: Awaited<ReturnType<typeof readRecycleGitPaths>>
): Promise<RecyclePlan> {
  const { tracked, directories } = await trackedPaths(gitPaths.groups, manifest)
  const gitlinks = new Set(gitPaths.gitlinks.map(folded))
  const root = await realpath(scope.worktreePath)
  const { dev } = await lstat(root, { bigint: true })
  const keep: ClassifiedPath[] = []
  const clean: ClassifiedPath[] = []
  const emptyDirs: ClassifiedPath[] = []
  const undeclared: string[] = []
  const shareKeys = new Set(scope.managedLinks.map((path) => folded(path.replaceAll('\\', '/'))))
  const keepSet = new Set(manifest.keep)
  const exactClean = new Set(manifest.clean.filter((rule) => !rule.includes('*')))
  const patterns = manifest.clean.filter((rule) => rule.includes('*'))
  const declarationAncestors = new Set(
    [...keepSet, ...exactClean].flatMap((path) =>
      path
        .split('/')
        .slice(0, -1)
        .map((_, index) =>
          path
            .split('/')
            .slice(0, index + 1)
            .join('/')
        )
    )
  )
  const spend = walkBudget()
  const walk = async (parent: string, depth: number): Promise<void> => {
    const siblings = new Set<string>()
    for await (const entry of await openDirectory(toHostFilesystemPath(join(root, parent)))) {
      await spend(depth)
      if (parent === '' && entry.name === '.git') {
        continue
      }
      const path = parent ? `${parent}/${entry.name}` : entry.name
      const leaf = folded(entry.name)
      if (!safeSegments(entry.name) || entry.name.includes('*') || siblings.has(leaf)) {
        throw new Error(`Unsafe or ambiguous recycle path: ${path}`)
      }
      siblings.add(leaf)
      const key = folded(path)
      const retained = keepSet.has(key)
      const erased = exactClean.has(key) || patterns.some((pattern) => matches(pattern, key))
      if (retained || erased) {
        const item = await inspectPath(
          root,
          path,
          dev,
          !manifest.declared && shareKeys.has(key) ? join(scope.repoPath, path) : undefined
        )
        if ((erased || manifest.declared) && !item.linked) {
          await inspectDeclaredTree(root, path, dev, spend)
        }
        ;(retained ? keep : clean).push(item)
      } else if (tracked.has(key) && (!entry.isDirectory() || gitlinks.has(key))) {
        if (gitlinks.has(key)) {
          if (!entry.isDirectory()) {
            throw new Error(`Unexpected Git submodule boundary: ${path}`)
          }
          await inspectPath(root, path, dev)
        }
        continue
      } else if (entry.isDirectory() && (directories.has(key) || declarationAncestors.has(key))) {
        await inspectPath(root, path, dev)
        await walk(path, depth + 1)
      } else if (entry.isDirectory()) {
        const empty = await inspectPureEmptyDirectory(root, path, dev, spend, depth + 1)
        if (empty) {
          emptyDirs.push(...empty)
        } else {
          undeclared.push(path)
          if (undeclared.length === 8) {
            return
          }
        }
      } else {
        undeclared.push(path)
        if (undeclared.length === 8) {
          return
        }
      }
    }
  }
  await walk('', 0)
  if (undeclared.length > 0) {
    throw new Error(
      `Add undeclared local paths to the recycle rule: ${undeclared.slice(0, 8).join(', ')}`
    )
  }
  return { keep, clean, emptyDirs }
}

export async function applyRecyclePlan(
  worktreePath: string,
  planned: RecyclePlan,
  verifyCheckout: () => Promise<void>
): Promise<void> {
  const root = await realpath(worktreePath)
  const { dev } = await lstat(root, { bigint: true })
  const spend = walkBudget()
  for (const item of planned.clean) {
    const verify = async (): Promise<boolean> => {
      await verifyCheckout()
      const current = await inspectPath(root, item.path, dev, item.target)
      if (current.identity !== item.identity || current.linked !== item.linked) {
        throw new Error(`Recycle clean target was replaced: ${item.path}`)
      }
      if (!item.linked) {
        await inspectDeclaredTree(root, item.path, dev, spend)
      }
      return true
    }
    const target = join(root, item.path)
    if (item.linked) {
      await verify()
      await unlink(toHostFilesystemPath(target))
    } else {
      await removeHostTree(target, { beforeAttempt: verify })
    }
  }
  for (const item of planned.emptyDirs) {
    await verifyCheckout()
    const current = await inspectPath(root, item.path, dev)
    if (current.identity !== item.identity || current.linked) {
      throw new Error(`Recycle empty directory was replaced: ${item.path}`)
    }
    await removeHostEmptyDirectory(join(root, item.path))
  }
}

export function assertRecyclePlanUnchanged(before: RecyclePlan, after: RecyclePlan): void {
  const fingerprint = (items: RecyclePlan['keep']) =>
    items
      .map((item) => `${item.path}:${item.identity}`)
      .sort()
      .join('\n')
  if (
    fingerprint(before.keep) !== fingerprint(after.keep) ||
    fingerprint(before.clean) !== fingerprint(after.clean)
  ) {
    throw new Error('Local recycle targets changed during checkout.')
  }
}
