import { version } from '../package.json'

// The stack has one version: calendar-app/package.json's, which every pull
// request bumps and scripts/version.mjs copies to the Pi agent. Each part is
// updated on its own though (the server and the Pi by a `docker compose pull`,
// the wall's page by a reload), so each says which one it is running.

/** The version of the code this is built into: the server's in the server, and the page's in a page, which can be older while a cache still holds it. */
export const APP_VERSION: string = version

/** `GET /api/displays/:id/versions`. */
export interface DisplayVersions {
  /** The server's. */
  server: string
  /** What each wall page connected for this display is running, without repeats: null for a page from before pages said. Empty when no wall is connected. */
  wall: (string | null)[]
  /** What the Pi agent last said it is, or null if it hasn't (no Pi, no MQTT, or an agent from before it said). */
  agent: string | null
}

/** Whether `version` is an earlier x.y.z than `than`. False when either is something else. */
export function isOlderVersion(version: string, than: string): boolean {
  const [a, b] = [version, than].map(text => /^(\d+)\.(\d+)\.(\d+)$/.exec(text)?.slice(1).map(Number))
  if (!a || !b) return false
  const index = a.findIndex((part, i) => part !== b[i])
  return index !== -1 && a[index]! < b[index]!
}
