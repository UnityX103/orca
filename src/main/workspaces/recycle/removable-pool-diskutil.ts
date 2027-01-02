import { constants } from 'node:fs'
import { access, lstat, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { runProcess } from '@orca/process-host'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'

export type DiskutilVolumeInfo = {
  deviceIdentifier: string
  volumeName: string
  volumeUuid: string
  mountPoint: string
  filesystemType: string
  filesystemName: string
  isApfs: boolean
  isInternal: boolean
  isRemovableOrExternal: boolean
  ejectable: boolean
  writable: boolean
}

export type DiskutilInfoRunner = (targetPath: string) => Promise<DiskutilVolumeInfo | null>

export type RemovablePoolBlockReason =
  | 'unsupported-platform'
  | 'diskutil-unavailable'
  | 'unsupported-filesystem'
  | 'not-external-volume'
  | 'volume-not-writable'
  | 'empty-mount-shell'
  | 'symlink-in-path'
  | 'not-a-directory'
  | 'nested-mount'
  | 'mount-path-mismatch'
  | 'volume-uuid-mismatch'
  | 'root-identity-mismatch'
  | 'marker-missing'
  | 'marker-symlink'
  | 'marker-invalid'
  | 'marker-mismatch'
  | 'permission-denied'

export type VerifiedPathChain =
  | {
      ok: true
      mountDev: bigint
      rootDev: bigint
      rootFileId: string
      rootBirthNs: string
      physicalMountPath: string
      physicalRootPath: string
    }
  | { ok: false; status: 'absent'; reason: string }
  | { ok: false; status: 'blocked'; code: RemovablePoolBlockReason; reason: string }

function decodeXmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_match, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&'
      case 'lt':
        return '<'
      case 'gt':
        return '>'
      case 'quot':
        return '"'
      case 'apos':
        return "'"
      default:
        if (entity.startsWith('#x') || entity.startsWith('#X')) {
          return String.fromCodePoint(Number.parseInt(entity.slice(2), 16))
        }
        if (entity.startsWith('#')) {
          return String.fromCodePoint(Number.parseInt(entity.slice(1), 10))
        }
        return `&${entity};`
    }
  })
}

/**
 * Parse top-level scalar entries from `diskutil info -plist` XML without leaking nested dict/array keys.
 */
export function parseDiskutilInfoPlist(xml: string): DiskutilVolumeInfo | null {
  const dictStart = xml.indexOf('<dict>')
  if (dictStart === -1) {
    return null
  }
  const tokens = xml.slice(dictStart).match(/<[^>]+>|[^<]+/g)
  if (!tokens) {
    return null
  }

  const topLevel = new Map<string, string | number | boolean>()
  let depth = 0
  let currentKey: string | null = null
  let pendingScalarTag: 'key' | 'string' | 'integer' | 'real' | null = null
  let scalarBuffer = ''

  for (const token of tokens) {
    if (token.startsWith('<!--') || token.startsWith('<?') || token.startsWith('<!')) {
      continue
    }
    if (token === '<dict>' || token === '<array>') {
      depth += 1
      if (depth > 1) {
        currentKey = null
      }
      continue
    }
    if (token === '</dict>' || token === '</array>') {
      depth -= 1
      if (depth <= 0) {
        break
      }
      continue
    }
    if (token === '<dict/>' || token === '<array/>') {
      if (depth === 1) {
        currentKey = null
      }
      continue
    }
    if (depth !== 1) {
      continue
    }
    if (token === '<key>') {
      pendingScalarTag = 'key'
      scalarBuffer = ''
      continue
    }
    if (token === '</key>' && pendingScalarTag === 'key') {
      currentKey = decodeXmlEntities(scalarBuffer)
      pendingScalarTag = null
      scalarBuffer = ''
      continue
    }
    if (token === '<true/>' || token === '<false/>' || token === '<string/>') {
      if (currentKey !== null) {
        topLevel.set(currentKey, token === '<true/>' ? true : token === '<false/>' ? false : '')
        currentKey = null
      }
      continue
    }
    if (token === '<string>' || token === '<integer>' || token === '<real>') {
      pendingScalarTag = token.slice(1, -1) as 'string' | 'integer' | 'real'
      scalarBuffer = ''
      continue
    }
    if (
      (token === '</string>' || token === '</integer>' || token === '</real>') &&
      pendingScalarTag === token.slice(2, -1)
    ) {
      if (currentKey !== null) {
        const text = decodeXmlEntities(scalarBuffer)
        if (pendingScalarTag === 'string') {
          topLevel.set(currentKey, text)
        } else {
          const parsed = Number(text)
          if (Number.isFinite(parsed)) {
            topLevel.set(currentKey, parsed)
          }
        }
        currentKey = null
      }
      pendingScalarTag = null
      scalarBuffer = ''
      continue
    }
    if (pendingScalarTag !== null && !token.startsWith('<')) {
      scalarBuffer += token
    }
  }

  const readString = (key: string): string => {
    const value = topLevel.get(key)
    return typeof value === 'string' ? value.trim() : ''
  }
  const readBool = (key: string): boolean | undefined => {
    const value = topLevel.get(key)
    return typeof value === 'boolean' ? value : undefined
  }

  const deviceIdentifier = readString('DeviceIdentifier')
  const mountPoint = readString('MountPoint')
  const volumeUuid = (readString('VolumeUUID') || readString('DiskUUID')).toUpperCase()
  const filesystemType = readString('FilesystemType')
  const filesystemName = readString('FilesystemName')
  if (!deviceIdentifier && !mountPoint && !volumeUuid) {
    return null
  }
  const fsNormalized = (filesystemType || filesystemName).toLowerCase()
  const isInternal = readBool('Internal') === true
  const isRemovableOrExternal =
    readBool('RemovableMediaOrExternalDevice') === true ||
    readBool('Removable') === true ||
    readBool('RemovableMedia') === true ||
    readBool('Ejectable') === true ||
    readBool('Internal') === false
  const writableVolume = readBool('WritableVolume')
  const writableMedia = readBool('WritableMedia')
  const locked = readBool('Locked') === true

  return {
    deviceIdentifier,
    volumeName: readString('VolumeName'),
    volumeUuid,
    mountPoint,
    filesystemType,
    filesystemName,
    isApfs: fsNormalized === 'apfs',
    isInternal,
    isRemovableOrExternal,
    ejectable: readBool('Ejectable') === true,
    writable: writableVolume === true && writableMedia !== false && !locked
  }
}

async function resolveMountPointForDiskutil(targetPath: string): Promise<string> {
  const start = resolve(targetPath)
  let current = start
  const startStat = await lstat(current, { bigint: true }).catch(() => null)
  if (!startStat) {
    return start
  }
  while (true) {
    const parent = dirname(current)
    if (parent === current) {
      return current
    }
    const parentStat = await lstat(parent, { bigint: true }).catch(() => null)
    if (!parentStat || parentStat.dev !== startStat.dev) {
      return current
    }
    current = parent
  }
}

export async function probeDiskutilVolumeInfo(
  targetPath: string
): Promise<DiskutilVolumeInfo | null> {
  if (process.platform !== 'darwin') {
    return null
  }
  const mountPoint = await resolveMountPointForDiskutil(targetPath)
  const result = await runProcess({
    program: '/usr/sbin/diskutil',
    args: ['info', '-plist', mountPoint],
    timeoutMs: 8_000,
    maxOutputBytes: 512 * 1024,
    killOnOutputLimit: true,
    terminationBarrier: 'wait-for-posix-group'
  })
  if (result.timedOut || result.outputTruncated || result.code !== 0 || !result.stdout.trim()) {
    return null
  }
  return parseDiskutilInfoPlist(result.stdout)
}

export function areDarwinMountPathsEquivalent(left: string, right: string): boolean {
  if (areWorktreePathsEqual(left, right)) {
    return true
  }
  const normalize = (value: string): string =>
    resolve(value)
      .replace(/^\/private(?=\/(?:tmp|var)(?:\/|$))/, '')
      .normalize('NFC')
      .toLowerCase()
  return normalize(left) === normalize(right)
}

export function isAbsentFilesystemCode(code: string | undefined): boolean {
  return (
    code === 'ENOENT' ||
    code === 'ENOTDIR' ||
    code === 'ENODEV' ||
    code === 'ENXIO' ||
    code === 'ESTALE'
  )
}

function isPermissionCode(code: string | undefined): boolean {
  return code === 'EACCES' || code === 'EPERM'
}

/**
 * Walk every path segment from mountPath down to rootPath via no-follow lstat, rejecting
 * empty `/Volumes/<name>` shell directories, symlinks, and nested mounts.
 */
export async function verifyRemovablePathChain(
  mountPath: string,
  rootPath: string
): Promise<VerifiedPathChain> {
  if (!isAbsolute(mountPath) || !isAbsolute(rootPath)) {
    return {
      ok: false,
      status: 'blocked',
      code: 'mount-path-mismatch',
      reason: 'Mount path and root path must be absolute.'
    }
  }
  const resolvedMount = resolve(mountPath)
  const resolvedRoot = resolve(rootPath)
  const rel = relative(resolvedMount, resolvedRoot)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    return {
      ok: false,
      status: 'blocked',
      code: 'mount-path-mismatch',
      reason: 'External pool root must be a subdirectory inside its mount path.'
    }
  }

  let mountStat
  try {
    mountStat = await lstat(resolvedMount, { bigint: true })
  } catch (error) {
    const code = getErrorCode(error)
    if (isAbsentFilesystemCode(code)) {
      return {
        ok: false,
        status: 'absent',
        reason: `Volume mount path is absent: ${resolvedMount}`
      }
    }
    if (isPermissionCode(code)) {
      return {
        ok: false,
        status: 'blocked',
        code: 'permission-denied',
        reason: `Permission denied accessing mount path: ${resolvedMount}`
      }
    }
    throw error
  }
  if (mountStat.isSymbolicLink()) {
    return {
      ok: false,
      status: 'blocked',
      code: 'symlink-in-path',
      reason: `Mount path is a symbolic link: ${resolvedMount}`
    }
  }
  if (!mountStat.isDirectory()) {
    return {
      ok: false,
      status: 'blocked',
      code: 'not-a-directory',
      reason: `Mount path is not a directory: ${resolvedMount}`
    }
  }

  // Reject unmounted empty shell directories sitting directly under /Volumes on the boot volume.
  if (areWorktreePathsEqual(dirname(resolvedMount), '/Volumes')) {
    const volumesStat = await lstat('/Volumes', { bigint: true }).catch(() => null)
    if (volumesStat && volumesStat.dev === mountStat.dev) {
      return {
        ok: false,
        status: 'blocked',
        code: 'empty-mount-shell',
        reason: `Mount path ${resolvedMount} is an unmounted shell directory on the boot volume.`
      }
    }
  }

  const segments = rel.split(sep).filter(Boolean)
  let current = resolvedMount
  let lastStat = mountStat
  for (const segment of segments) {
    current = join(current, segment)
    try {
      lastStat = await lstat(current, { bigint: true })
    } catch (error) {
      const code = getErrorCode(error)
      if (isAbsentFilesystemCode(code)) {
        return { ok: false, status: 'absent', reason: `Pool directory is absent: ${current}` }
      }
      if (isPermissionCode(code)) {
        return {
          ok: false,
          status: 'blocked',
          code: 'permission-denied',
          reason: `Permission denied inspecting ${current}`
        }
      }
      throw error
    }
    if (lastStat.isSymbolicLink()) {
      return {
        ok: false,
        status: 'blocked',
        code: 'symlink-in-path',
        reason: `Symbolic link component forbidden in removable pool path: ${current}`
      }
    }
    if (!lastStat.isDirectory()) {
      return {
        ok: false,
        status: 'blocked',
        code: 'not-a-directory',
        reason: `Path component is not a directory: ${current}`
      }
    }
    if (lastStat.dev !== mountStat.dev) {
      return {
        ok: false,
        status: 'blocked',
        code: 'nested-mount',
        reason: `Nested mount boundary detected at ${current}.`
      }
    }
  }

  try {
    await access(resolvedRoot, constants.R_OK | constants.W_OK | constants.X_OK)
  } catch (error) {
    const code = getErrorCode(error)
    if (isAbsentFilesystemCode(code)) {
      return { ok: false, status: 'absent', reason: `Pool root disappeared: ${resolvedRoot}` }
    }
    return {
      ok: false,
      status: 'blocked',
      code: 'permission-denied',
      reason: `Pool root is not readable/writable: ${resolvedRoot}`
    }
  }

  const [physicalMountPath, physicalRootPath] = await Promise.all([
    realpath(resolvedMount),
    realpath(resolvedRoot)
  ])
  if (!areDarwinMountPathsEquivalent(physicalMountPath, resolvedMount)) {
    return {
      ok: false,
      status: 'blocked',
      code: 'mount-path-mismatch',
      reason: `Mount path ${resolvedMount} resolves to unexpected path ${physicalMountPath}.`
    }
  }
  if (!areDarwinMountPathsEquivalent(physicalRootPath, resolvedRoot)) {
    return {
      ok: false,
      status: 'blocked',
      code: 'symlink-in-path',
      reason: `Pool root ${resolvedRoot} resolves to unexpected path ${physicalRootPath}.`
    }
  }

  return {
    ok: true,
    mountDev: mountStat.dev,
    rootDev: lastStat.dev,
    rootFileId: String(lastStat.ino),
    rootBirthNs: String(lastStat.birthtimeNs),
    physicalMountPath,
    physicalRootPath
  }
}

export function validateDiskutilEligibility(
  diskutil: DiskutilVolumeInfo | null,
  expectedMountPath: string,
  expectedVolumeUuid?: string
):
  | { ok: true; diskutil: DiskutilVolumeInfo }
  | { ok: false; code: RemovablePoolBlockReason; reason: string } {
  if (!diskutil) {
    return {
      ok: false,
      code: 'diskutil-unavailable',
      reason: 'Could not read volume metadata from diskutil.'
    }
  }
  if (!diskutil.isApfs) {
    return {
      ok: false,
      code: 'unsupported-filesystem',
      reason: `Only macOS APFS external volumes are supported (found ${diskutil.filesystemType || diskutil.filesystemName || 'unknown'}).`
    }
  }
  if (!diskutil.isRemovableOrExternal || diskutil.isInternal) {
    return {
      ok: false,
      code: 'not-external-volume',
      reason:
        'External recycle pools require a removable or external APFS volume, not an internal boot disk.'
    }
  }
  if (!diskutil.writable) {
    return {
      ok: false,
      code: 'volume-not-writable',
      reason: 'The external APFS volume is read-only or locked.'
    }
  }
  if (
    !diskutil.mountPoint ||
    !areDarwinMountPathsEquivalent(diskutil.mountPoint, expectedMountPath)
  ) {
    return {
      ok: false,
      code: 'mount-path-mismatch',
      reason: `Expected mount point ${expectedMountPath}, but diskutil reported ${diskutil.mountPoint || 'unmounted'}.`
    }
  }
  if (!diskutil.volumeUuid) {
    return {
      ok: false,
      code: 'volume-uuid-mismatch',
      reason: 'The external APFS volume has no readable VolumeUUID.'
    }
  }
  if (
    expectedVolumeUuid &&
    diskutil.volumeUuid.toUpperCase() !== expectedVolumeUuid.toUpperCase()
  ) {
    return {
      ok: false,
      code: 'volume-uuid-mismatch',
      reason: `Volume UUID mismatch: expected ${expectedVolumeUuid}, found ${diskutil.volumeUuid}.`
    }
  }
  return { ok: true, diskutil }
}
