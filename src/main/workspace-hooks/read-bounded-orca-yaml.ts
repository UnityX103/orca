import { open } from 'node:fs/promises'
import { parseOrcaYaml } from '../../shared/workspace-setup/orca-yaml'
import { MAX_ORCA_YAML_BYTES } from '../../shared/workspace-setup/orca-yaml-file-limit'
import type { OrcaHooks } from '../../shared/workspace-setup/orca-yaml-hook-types'

export async function readBoundedOrcaYamlFile(filePath: string): Promise<OrcaHooks | null> {
  const handle = await open(filePath, 'r')
  try {
    const stats = await handle.stat()
    if (!stats.isFile() || stats.size > MAX_ORCA_YAML_BYTES) {
      return null
    }
    const buffer = Buffer.alloc(stats.size + 1)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return bytesRead === stats.size ? parseOrcaYaml(buffer.toString('utf8', 0, bytesRead)) : null
  } finally {
    await handle.close()
  }
}
