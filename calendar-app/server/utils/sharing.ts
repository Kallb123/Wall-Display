import { join } from 'node:path'
import { resolveDataDir } from '../db/paths'
import { SHARED_DIR_NAME } from '../sharing/files'
import type { SharingService } from '../sharing/service'
import { getSharing } from '../sharing/state'

/**
 * The sharing service, or undefined when sharing is turned off (`share.enabled:
 * false`). Started at boot by `server/plugins/07.photos.ts`. Server code only.
 * Call it inside a handler, not at import time.
 */
export function useSharing(): SharingService | undefined {
  return getSharing()
}

/** The folder the shared photos are kept in, under the data directory. Server code only. */
export function useSharedDir(): string {
  return join(resolveDataDir({ env: process.env, dev: import.meta.dev, rootDir: process.cwd() }), SHARED_DIR_NAME)
}
