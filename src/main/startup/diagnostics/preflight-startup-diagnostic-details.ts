import { app } from 'electron'
import os from 'node:os'

/** Details for the pre-single-instance-lock startup diagnostic: app/platform identity and the userData
 *  path captured before lock acquisition. Pure — no synchronous fs/child_process work. */
export function preLockStartupDiagnosticDetails(): Record<string, unknown> {
  return {
    version: app.getVersion(),
    packaged: app.isPackaged,
    platform: process.platform,
    osRelease: os.release(),
    userData: app.getPath('userData'),
    e2eUserData: Boolean(process.env.ORCA_E2E_USER_DATA_DIR)
  }
}
