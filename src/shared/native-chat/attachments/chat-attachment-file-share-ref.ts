// Virtual relative-path tokens letting older mobile shells (whose native.file.share accepts only
// worktreeId + relativePath) stream committed chat attachments and granted terminal artifacts
// through files.stat / files.readChunk while keeping strict store/grant boundaries and real filenames.
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../agent-session/agent-session-attachments'

const CHAT_ATTACHMENT_SHARE_PREFIX = '__orca_chat_attachment__/'
const TERMINAL_ARTIFACT_SHARE_PREFIX = '__orca_terminal_artifact__/'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ATTACHMENT_TAIL_PATTERN = new RegExp(
  `(?:^|[\\\\/])${AGENT_SESSION_ATTACHMENTS_DIR_NAME}[\\\\/]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})[\\\\/]([^\\\\/\\0]+)$`,
  'i'
)

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const BASE64URL_LOOKUP = new Int16Array(128).fill(-1)
for (let index = 0; index < BASE64URL_ALPHABET.length; index += 1) {
  BASE64URL_LOOKUP[BASE64URL_ALPHABET.charCodeAt(index)] = index
}

function isSafeFilenameSegment(name: string): boolean {
  return (
    name.length > 0 &&
    name !== '.' &&
    name !== '..' &&
    name !== '.upload.part' &&
    !name.startsWith('.upload.part-') &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !name.includes('\0')
  )
}

function encodeBase64UrlUtf8(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0
    out += BASE64URL_ALPHABET[a >> 2]
    out += BASE64URL_ALPHABET[((a & 3) << 4) | (b >> 4)]
    if (i + 1 < bytes.length) {
      out += BASE64URL_ALPHABET[((b & 15) << 2) | (c >> 6)]
    }
    if (i + 2 < bytes.length) {
      out += BASE64URL_ALPHABET[c & 63]
    }
  }
  return out
}

function decodeBase64UrlUtf8(encoded: string): string | null {
  if (!encoded || encoded.length % 4 === 1) {
    return null
  }
  const out = new Uint8Array(Math.floor((encoded.length * 3) / 4))
  let pos = 0
  for (let i = 0; i < encoded.length; i += 4) {
    const remaining = encoded.length - i
    const c0 = encoded.charCodeAt(i)
    const c1 = encoded.charCodeAt(i + 1)
    const c2 = remaining > 2 ? encoded.charCodeAt(i + 2) : 0
    const c3 = remaining > 3 ? encoded.charCodeAt(i + 3) : 0
    if (c0 >= 128 || c1 >= 128 || c2 >= 128 || c3 >= 128) {
      return null
    }
    const v0 = BASE64URL_LOOKUP[c0]!
    const v1 = BASE64URL_LOOKUP[c1]!
    const v2 = remaining > 2 ? BASE64URL_LOOKUP[c2]! : 0
    const v3 = remaining > 3 ? BASE64URL_LOOKUP[c3]! : 0
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      return null
    }
    out[pos++] = (v0 << 2) | (v1 >> 4)
    if (remaining > 2) {
      out[pos++] = ((v1 & 15) << 4) | (v2 >> 2)
    }
    if (remaining > 3) {
      out[pos++] = ((v2 & 3) << 6) | v3
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(out.subarray(0, pos))
  } catch {
    return null
  }
}

export function encodeChatAttachmentShareRelativePath(attachmentPath: string): string | null {
  if (attachmentPath.includes('\0') || attachmentPath.split(/[\\/]/).includes('..')) {
    return null
  }
  const match = ATTACHMENT_TAIL_PATTERN.exec(attachmentPath)
  const uploadId = match?.[1]?.toLowerCase()
  const name = match?.[2]
  if (!uploadId || !name || !isSafeFilenameSegment(name)) {
    return null
  }
  const encodedPath = encodeBase64UrlUtf8(attachmentPath)
  if (!encodedPath) {
    return null
  }
  return `${CHAT_ATTACHMENT_SHARE_PREFIX}${uploadId}/${encodedPath}/${name}`
}

export function parseChatAttachmentShareRelativePath(
  relativePath: string
): { uploadId: string; name: string; attachmentPath: string | null } | null {
  if (!relativePath.startsWith(CHAT_ATTACHMENT_SHARE_PREFIX)) {
    return null
  }
  const rest = relativePath.slice(CHAT_ATTACHMENT_SHARE_PREFIX.length)
  const parts = rest.split('/')
  if (parts.length === 2) {
    const [uploadId, name] = parts
    if (!uploadId || !name || !UUID_PATTERN.test(uploadId) || !isSafeFilenameSegment(name)) {
      return null
    }
    return { uploadId: uploadId.toLowerCase(), name, attachmentPath: null }
  }
  if (parts.length !== 3) {
    return null
  }
  const [uploadId, encodedPath, name] = parts
  if (
    !uploadId ||
    !encodedPath ||
    !name ||
    !UUID_PATTERN.test(uploadId) ||
    !isSafeFilenameSegment(name)
  ) {
    return null
  }
  const attachmentPath = decodeBase64UrlUtf8(encodedPath)
  if (
    !attachmentPath ||
    attachmentPath.includes('\0') ||
    attachmentPath.split(/[\\/]/).includes('..')
  ) {
    return null
  }
  const match = ATTACHMENT_TAIL_PATTERN.exec(attachmentPath)
  if (match?.[1]?.toLowerCase() !== uploadId.toLowerCase() || match?.[2] !== name) {
    return null
  }
  return { uploadId: uploadId.toLowerCase(), name, attachmentPath }
}

export function encodeTerminalArtifactShareRelativePath(
  grantId: string,
  absolutePath: string
): string | null {
  if (!grantId || grantId.includes('/') || grantId.includes('\\') || grantId.includes('\0')) {
    return null
  }
  const basename = absolutePath.split(/[\\/]/).findLast(Boolean) ?? ''
  if (!isSafeFilenameSegment(basename)) {
    return null
  }
  const encodedPath = encodeBase64UrlUtf8(absolutePath)
  if (!encodedPath) {
    return null
  }
  return `${TERMINAL_ARTIFACT_SHARE_PREFIX}${grantId}/${encodedPath}/${basename}`
}

export function parseTerminalArtifactShareRelativePath(
  relativePath: string
): { grantId: string; absolutePath: string } | null {
  if (!relativePath.startsWith(TERMINAL_ARTIFACT_SHARE_PREFIX)) {
    return null
  }
  const rest = relativePath.slice(TERMINAL_ARTIFACT_SHARE_PREFIX.length)
  const parts = rest.split('/')
  if (parts.length !== 3) {
    return null
  }
  const [grantId, encodedPath, basename] = parts
  if (!grantId || !encodedPath || !basename || !isSafeFilenameSegment(basename)) {
    return null
  }
  const absolutePath = decodeBase64UrlUtf8(encodedPath)
  if (!absolutePath) {
    return null
  }
  const actualBasename = absolutePath.split(/[\\/]/).findLast(Boolean) ?? ''
  if (actualBasename !== basename) {
    return null
  }
  return { grantId, absolutePath }
}
