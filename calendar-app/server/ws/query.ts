import { SOCKET_ROLES } from '../../shared/display'
import type { SocketRole } from '../../shared/display'

// Reads `/_ws?display=<id>&role=display|remote&version=<the page's>`. Pure, so the handler can
// refuse a bad connection before the upgrade and a test needs no socket.

export type SocketQuery =
  /** `version` is the app version the page is running, or null when it didn't say (a page from before it did). */
  | { ok: true, displayId: string, role: SocketRole, version: string | null }
  /** `status` is the HTTP status to refuse the upgrade with. */
  | { ok: false, status: 400 | 404, message: string }

export function parseSocketQuery(url: string, hasDisplay: (displayId: string) => boolean): SocketQuery {
  const { searchParams } = new URL(url, 'http://localhost')
  const displayId = searchParams.get('display')
  const role = searchParams.get('role')

  if (!displayId) return { ok: false, status: 400, message: 'display is required' }
  if (!SOCKET_ROLES.includes(role as SocketRole)) return { ok: false, status: 400, message: `role must be ${SOCKET_ROLES.join(' or ')}` }
  if (!hasDisplay(displayId)) return { ok: false, status: 404, message: `Unknown display "${displayId}"` }
  // The remote shows it, so anything that isn't a version counts as not said. It never refuses the connection.
  const version = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.exec(searchParams.get('version') ?? '')?.[0] ?? null
  return { ok: true, displayId, role: role as SocketRole, version }
}
