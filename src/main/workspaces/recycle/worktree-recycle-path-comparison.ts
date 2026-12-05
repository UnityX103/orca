import { containsPath, getPathOps } from '../removal/worktree-removal-home-guard'

export function normalizeMacRecyclePath(path: string): string {
  return path
    .replace(/^\/System\/Volumes\/Data(?=\/)/, '')
    .replace(/^\/private(?=\/(?:var|tmp|etc)(?:\/|$))/, '')
    .normalize('NFC')
}

export function pathInsideRecycleWorkspace(
  root: string,
  path: string,
  platform = process.platform
): boolean {
  const normalize =
    platform === 'darwin' ? normalizeMacRecyclePath : (value: string) => value.normalize('NFC')
  return containsPath(normalize(root), normalize(path), getPathOps(root, path))
}
