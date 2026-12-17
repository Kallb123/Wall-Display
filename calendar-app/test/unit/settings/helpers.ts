import { createConfigSchema } from '../../../server/config/schema'
import type { AppConfig } from '../../../server/config/schema'

/** A config as written (before defaults) for the preferences tests: two displays, with `extra` merged on top at the top level and `display` into the first display. */
export function rawConfig(extra: Record<string, unknown> = {}, display: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    people: [{ id: 'mum', name: 'Mum', colour: '#C67139' }],
    displays: [{ id: 'hallway', name: 'Hallway', ...display }, { id: 'kitchen', name: 'Kitchen', theme: 'dark' }],
    ...structuredClone(extra),
  }
}

/** `rawConfig`, parsed (defaults filled in). */
export function parsedConfig(extra: Record<string, unknown> = {}, display: Record<string, unknown> = {}): AppConfig {
  return createConfigSchema('/etc/wallcal').parse(rawConfig(extra, display))
}

export const ALARM = { alarm: { entity_id: 'sensor.phone_next_alarm' }, homeassistant: { url: 'http://ha.local:8123', token: 'secret-token' } }
export const PHOTOS = { photos: { interval_seconds: 30 } }
