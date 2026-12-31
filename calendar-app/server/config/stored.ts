import { createHash } from 'node:crypto'
import { isSecretRef, secretRef } from './load'

// The config as the database keeps it (issue 207). Pure: nothing here reads a
// file or the database.
//
// The stored config is the config as it would be written in the YAML: plain
// data, before the schema fills in defaults, with `{ "$secret": "<name>" }` in
// place of each secret. It is kept one top-level key (a section) per row, so a
// change to one part of it writes one row and names the part that changed.

/** The config's top-level keys, in the order config.example.yaml has them. A test checks these are the schema's keys. */
export const CONFIG_SECTIONS = [
  'timezone',
  'people',
  'groups',
  'calendars',
  'event_styles',
  'bins',
  'homeassistant',
  'displays',
  'button',
  'remote',
  'policies',
  'sync',
  'mqtt',
  'weather',
  'alarm',
  'timers',
  'photos',
  'share',
  'cameras',
  'triggers',
] as const
export type ConfigSection = (typeof CONFIG_SECTIONS)[number]

export const isConfigSection = (key: string): key is ConfigSection => (CONFIG_SECTIONS as readonly string[]).includes(key)

/** The config as written: a value for each section that is set. A section left out is not set, as a key left out of the YAML. */
export type RawConfig = Partial<Record<ConfigSection, unknown>>

/** `raw`'s sections in `CONFIG_SECTIONS` order, leaving out any that are undefined. Throws for a key that is not a section (the schema would refuse it anyway). */
export function sectionsOf(raw: Record<string, unknown>): RawConfig {
  for (const key of Object.keys(raw)) {
    if (!isConfigSection(key)) throw new Error(`"${key}" is not a part of the config`)
  }
  return Object.fromEntries(CONFIG_SECTIONS.filter(key => raw[key] !== undefined).map(key => [key, raw[key]])) as RawConfig
}

/** JSON with every object's keys sorted, so the same data always gives the same text whatever order it was written in. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

export function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/** A hash of each section, to tell later whether the YAML's copy of it changed. */
export function sectionHashes(raw: RawConfig): Record<string, string> {
  return Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, hashText(stableJson(value))]))
}

export function sameValue(a: unknown, b: unknown): boolean {
  return stableJson(a) === stableJson(b)
}

/** The sections whose values differ between `before` and `after`, in `CONFIG_SECTIONS` order: changed, added or removed. */
export function changedSections(before: RawConfig, after: RawConfig): ConfigSection[] {
  return CONFIG_SECTIONS.filter(key => !sameValue(before[key], after[key]))
}

// Secrets ---------------------------------------------------------------------

/** Every secret name `node` refers to. */
export function secretNamesIn(node: unknown, into = new Set<string>()): Set<string> {
  if (isSecretRef(node)) into.add(node.$secret.trim())
  else if (Array.isArray(node)) node.forEach(item => secretNamesIn(item, into))
  else if (typeof node === 'object' && node !== null) Object.values(node).forEach(item => secretNamesIn(item, into))
  return into
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** A name for a secret made from its place in the config: lower case letters, digits and _. */
function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'secret'
}

/** A place in the config that holds a secret, as the object that holds it, its key and the name it gets when written in the config itself. */
interface SecretPlace {
  holder: Record<string, unknown>
  key: string
  name: string
}

/**
 * The places that hold a secret: the Home Assistant token, the MQTT password,
 * the PIN, an ICS calendar's address (Google's secret address is the
 * calendar's password), and the photo sources' keys. The settings routes never
 * return any of them, and the database keeps each in `config_secrets`.
 */
function secretPlaces(raw: Record<string, unknown>): SecretPlace[] {
  const places: SecretPlace[] = []
  const at = (holder: unknown, key: string, name: string) => {
    if (isRecord(holder) && holder[key] !== undefined) places.push({ holder, key, name })
  }
  at(raw.homeassistant, 'token', 'homeassistant_token')
  at(raw.mqtt, 'password', 'mqtt_password')
  at(raw.remote, 'pin', 'remote_pin')
  if (Array.isArray(raw.calendars)) {
    raw.calendars.forEach((calendar, index) => {
      if (!isRecord(calendar) || !isRecord(calendar.source) || calendar.source.type !== 'ics') return
      at(calendar.source, 'url', `calendar_${slug(typeof calendar.id === 'string' ? calendar.id : String(index))}_url`)
    })
  }
  if (isRecord(raw.photos)) {
    at(raw.photos.immich, 'api_key', 'immich_api_key')
    at(raw.photos.unsplash, 'access_key', 'unsplash_access_key')
    at(raw.photos.google, 'client_secret', 'google_client_secret')
  }
  return places
}

/**
 * Takes each secret written into the config itself (not as `!secret`) out of
 * it: a copy of `raw` with a `SecretRef` in its place, and the secrets, by the
 * name each was given. The name says where it was, such as
 * `homeassistant_token` or `calendar_family_url`, with a number added if it
 * is taken by another secret the config names. `raw` is not changed. Only text
 * is moved: anything else is left for the schema to refuse.
 */
export function moveInlineSecrets(raw: RawConfig): { raw: RawConfig, secrets: Record<string, string> } {
  const copy = structuredClone(raw) as Record<string, unknown>
  const taken = secretNamesIn(copy)
  const secrets: Record<string, string> = {}
  for (const { holder, key, name } of secretPlaces(copy)) {
    const value = holder[key]
    if (typeof value !== 'string') continue
    let unique = name
    for (let n = 2; taken.has(unique); n++) unique = `${name}_${n}`
    taken.add(unique)
    secrets[unique] = value
    holder[key] = secretRef(unique)
  }
  return { raw: copy as RawConfig, secrets }
}
