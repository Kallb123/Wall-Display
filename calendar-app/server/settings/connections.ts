import { z } from 'zod'
import type { ConnectionSettings, ConnectionsRefusal, SecretState } from '../../shared/settings'
import { isSecretRef, secretEnvName, secretRef } from '../config/load'
import { secretNamesIn } from '../config/stored'
import type { RawConfig } from '../config/stored'

// Home Assistant, MQTT and the PIN, as the System and Home Assistant tabs edit them (issue 207).
// Pure: nothing here reads the environment or the database. The routes hand in
// the stored config as written (`ConfigStore.raw()`) and the environment, and
// pass what comes back to `ConfigStore.write`, which checks the whole config.
//
// A secret is write-only. What leaves here is a `SecretState`, never a value:
// the Home Assistant token, the MQTT username and password and the PIN, and the
// credentials a Home Assistant address might carry.

/** What a save hands to `ConfigStore.write`: the config as written, and the secrets to set by name (null removes one). */
export interface ConfigChange {
  raw: RawConfig
  secrets: Record<string, string | null>
}

/** The body is wrong, so nothing was saved. The routes answer it as a 400 with `refusal` as the data. */
export class ConnectionsRefusedError extends Error {
  readonly refusal: ConnectionsRefusal

  constructor(refusal: ConnectionsRefusal) {
    super([...Object.entries(refusal.fields).map(([field, problem]) => `${field} ${problem}`), ...refusal.problems].join('; ') || 'Connection settings not saved')
    this.name = 'ConnectionsRefusedError'
    this.refusal = refusal
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

// Reading ---------------------------------------------------------------------

export type Environment = Record<string, string | undefined>

/** Where a stored secret comes from. Its value is never looked at, except to see whether the environment sets one. */
export function secretState(value: unknown, env: Environment): SecretState {
  if (value === undefined || value === null) return 'not_set'
  if (isSecretRef(value)) {
    const name = value.$secret.trim()
    const fromEnv = env[secretEnvName(name)]
    return fromEnv !== undefined && fromEnv.trim() !== '' ? 'environment' : 'saved'
  }
  return typeof value === 'string' && value !== '' ? 'saved' : 'not_set'
}

/** A Home Assistant address with no userinfo, query or fragment, and no lone trailing slash. An address that does not parse gives ''. */
export function redactedHaUrl(value: unknown): string {
  if (typeof value !== 'string') return ''
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return ''
  }
  return `${url.protocol}//${url.host}${url.pathname === '/' ? '' : url.pathname}`
}

/** The broker's scheme, host and port, as `brokerName` in `server/mqtt/client.ts` gives it. */
function brokerOf(value: unknown): string {
  if (typeof value !== 'string') return ''
  try {
    const broker = new URL(value)
    return `${broker.protocol}//${broker.host}`
  } catch {
    return ''
  }
}

/** The connections as stored, for `GET /api/settings/connection-settings`. */
export function connectionSettings(raw: RawConfig, env: Environment): ConnectionSettings {
  const ha = isRecord(raw.homeassistant) ? raw.homeassistant : undefined
  const mqtt = isRecord(raw.mqtt) ? raw.mqtt : undefined
  const remote = isRecord(raw.remote) ? raw.remote : undefined
  return {
    homeassistant: ha ? { url: redactedHaUrl(ha.url), token: secretState(ha.token, env) } : null,
    mqtt: mqtt
      ? {
          url: brokerOf(mqtt.url),
          username: secretState(mqtt.username, env),
          password: secretState(mqtt.password, env),
          client_id: typeof mqtt.client_id === 'string' ? mqtt.client_id : 'wallcal',
          discovery: typeof mqtt.discovery === 'boolean' ? mqtt.discovery : true,
          discovery_prefix: typeof mqtt.discovery_prefix === 'string' ? mqtt.discovery_prefix : 'homeassistant',
        }
      : null,
    pin: secretState(remote?.pin, env),
  }
}

// Bodies ----------------------------------------------------------------------

/** A string field: the problem is worded for the field, whatever was sent. */
const wording = (what: string) => (issue: { input?: unknown }) => issue.input === undefined ? 'is needed' : `must be ${what}`
const text = (what = 'text') => z.string({ error: wording(what) }).trim().min(1, 'must not be empty')

const homeAssistantBody = z.strictObject({
  url: text('an address such as http://homeassistant.local:8123'),
  token: text('text').optional(),
})

const mqttBody = z.strictObject({
  url: text('an address such as mqtt://mosquitto:1883'),
  username: text('text, or null to clear it').nullable().optional(),
  password: text('text, or null to clear it').nullable().optional(),
  client_id: text('text').optional(),
  discovery: z.boolean({ error: wording('true or false') }).optional(),
  discovery_prefix: text('text').optional(),
})

const pinBody = z.strictObject({
  pin: z.string({ error: wording('4 to 12 digits, in quotes, or null to turn the PIN off') })
    .regex(/^\d{4,12}$/, 'must be 4 to 12 digits')
    .nullable(),
})

function parseBody<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body)
  if (result.success) return result.data
  const fields: Record<string, string> = {}
  const problems: string[] = []
  for (const issue of result.error.issues) {
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) fields[key] ??= 'is not a setting here'
    } else if (typeof issue.path[0] === 'string') {
      fields[issue.path[0]] ??= issue.message
    } else {
      problems.push(isRecord(body) ? issue.message : 'The body must be a JSON object')
    }
  }
  throw new ConnectionsRefusedError({ fields, problems })
}

/**
 * Sorts the problems `ConfigRefusedError` holds into a refusal. A problem that
 * starts with `<section>.<field>` for one of the section's body fields is that
 * field's (`remote.pin` is the body's `pin`); every other problem, such as a
 * feature that still needs Home Assistant, is kept whole.
 */
export function refusalFromProblems(problems: readonly string[], section: 'homeassistant' | 'mqtt' | 'remote', fieldNames: readonly string[]): ConnectionsRefusal {
  const fields: Record<string, string> = {}
  const rest: string[] = []
  for (const problem of problems) {
    const match = /^([a-z_]+)\.([a-z_]+)(?:\[\d+\])?: (.*)$/s.exec(problem)
    if (match && match[1] === section && fieldNames.includes(match[2]!)) fields[match[2]!] ??= match[3]!
    else rest.push(problem)
  }
  return { fields, problems: rest }
}

export const HOME_ASSISTANT_FIELDS = ['url', 'token'] as const
export const MQTT_FIELDS = ['url', 'username', 'password', 'client_id', 'discovery', 'discovery_prefix'] as const
/** `remote.pin` is the body's `pin`. */
export const PIN_FIELDS = ['pin'] as const

// Writing ---------------------------------------------------------------------

/** The name a secret keeps if its place already refers to one (a YAML `!secret ha_token`), else `fallback`, made unique among the names the config uses elsewhere. */
export function secretName(current: unknown, fallback: string, raw: RawConfig): string {
  if (isSecretRef(current) && current.$secret.trim() !== '') return current.$secret.trim()
  const taken = secretNamesIn(raw)
  let name = fallback
  for (let n = 2; taken.has(name); n++) name = `${fallback}_${n}`
  return name
}

function withoutKey<T extends Record<string, unknown>>(value: T, key: string): T {
  const copy = { ...value }
  Reflect.deleteProperty(copy, key)
  return copy
}

/** Sets up Home Assistant or changes it. A token left out keeps the saved one. The address keeps what is stored when it is the redacted one `GET` gave, so credentials in a stored address survive. */
export function applyHomeAssistant(raw: RawConfig, input: unknown): ConfigChange {
  const body = parseBody(homeAssistantBody, input)
  const current = isRecord(raw.homeassistant) ? raw.homeassistant : undefined
  const url = current && typeof current.url === 'string' && body.url === redactedHaUrl(current.url) ? current.url : body.url
  const secrets: Record<string, string | null> = {}
  let token: unknown = current?.token
  if (body.token !== undefined) {
    const name = secretName(current?.token, 'homeassistant_token', raw)
    secrets[name] = body.token
    token = secretRef(name)
  } else if (token === undefined) {
    throw new ConnectionsRefusedError({ fields: { token: 'is needed, as none is saved yet' }, problems: [] })
  }
  return { raw: { ...raw, homeassistant: { url, token } }, secrets }
}

/** Turns Home Assistant off. The config's own checks refuse it while something reads Home Assistant. */
export function removeHomeAssistant(raw: RawConfig): ConfigChange {
  return { raw: withoutKey(raw, 'homeassistant'), secrets: {} }
}

/** Turns MQTT on or changes it. For the username and password, left out keeps what is saved, null clears it. */
export function applyMqtt(raw: RawConfig, input: unknown): ConfigChange {
  const body = parseBody(mqttBody, input)
  const current = isRecord(raw.mqtt) ? raw.mqtt : {}
  const next: Record<string, unknown> = { ...current, url: body.url }
  const secrets: Record<string, string | null> = {}

  if (body.username === null) {
    Reflect.deleteProperty(next, 'username')
  } else if (body.username !== undefined) {
    // Plain in the config, unless the YAML had it as a !secret: then it stays one, under its name.
    if (isSecretRef(current.username)) {
      const name = current.username.$secret.trim()
      secrets[name] = body.username
    } else {
      next.username = body.username
    }
  }
  if (body.password === null) {
    Reflect.deleteProperty(next, 'password')
  } else if (body.password !== undefined) {
    const name = secretName(current.password, 'mqtt_password', raw)
    secrets[name] = body.password
    next.password = secretRef(name)
  }
  for (const key of ['client_id', 'discovery', 'discovery_prefix'] as const) {
    if (body[key] !== undefined) next[key] = body[key]
  }
  return { raw: { ...raw, mqtt: next }, secrets }
}

/** Turns MQTT off. */
export function removeMqtt(raw: RawConfig): ConfigChange {
  return { raw: withoutKey(raw, 'mqtt'), secrets: {} }
}

/** Sets, changes or (with null) turns off the PIN. */
export function applyPin(raw: RawConfig, input: unknown): ConfigChange {
  const body = parseBody(pinBody, input)
  const current = isRecord(raw.remote) ? raw.remote : {}
  if (body.pin === null) {
    const rest = withoutKey(current, 'pin')
    const next = withoutKey(raw, 'remote')
    return { raw: Object.keys(rest).length > 0 ? { ...next, remote: rest } : next, secrets: {} }
  }
  const name = secretName(current.pin, 'remote_pin', raw)
  return { raw: { ...raw, remote: { ...current, pin: secretRef(name) } }, secrets: { [name]: body.pin } }
}
