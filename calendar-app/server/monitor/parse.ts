// Turns the state of the monitor's media_player entity into what the app wants
// to know: whether it is on, and whether it shows the wall. Pure.
//
// - `off` and `standby` are off, and say nothing about the input.
// - `unavailable`, `unknown` and anything that isn't an entity state are
//   unknown for both: the monitor can't be reached, which is not the same as
//   being off, and the app never switches power on a guess.
// - Any other state (`on`, `playing`, `paused`, `idle`, `buffering`) is on. Its
//   `source` is then the wall if it is `wall_source` (ignoring case and
//   spaces), otherwise something else, with the entity's `app_name` where the
//   integration gives one.

export interface MonitorReading {
  power: 'on' | 'off' | null
  input: 'wall' | 'other' | null
  /** The app's name, only with input `other` and only where the entity has one. */
  app: string | null
}

const UNKNOWN: MonitorReading = { power: null, input: null, app: null }

export function readMonitor(raw: unknown, wallSource: string): MonitorReading {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return UNKNOWN
  const { state, attributes } = raw as { state?: unknown, attributes?: unknown }
  if (typeof state !== 'string') return UNKNOWN
  const name = state.trim().toLowerCase()
  if (name === 'unavailable' || name === 'unknown' || name === '') return UNKNOWN
  if (name === 'off' || name === 'standby') return { power: 'off', input: null, app: null }

  const attrs = typeof attributes === 'object' && attributes !== null && !Array.isArray(attributes) ? attributes as { source?: unknown, app_name?: unknown } : {}
  if (typeof attrs.source !== 'string' || attrs.source.trim() === '') return { power: 'on', input: null, app: null }
  if (attrs.source.trim().toLowerCase() === wallSource.trim().toLowerCase()) return { power: 'on', input: 'wall', app: null }
  const app = typeof attrs.app_name === 'string' && attrs.app_name.trim() !== '' ? attrs.app_name.trim() : null
  return { power: 'on', input: 'other', app }
}
