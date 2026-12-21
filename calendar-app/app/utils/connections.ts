import { PIN_PATTERN } from '../../shared/remote'
import type { ConnectionSettings, HomeAssistantUpdate, MqttUpdate, SecretState } from '../../shared/settings'
import { requestFailure } from './remote'

// The logic behind the connection forms on the System and Home Assistant tabs (issue 207): what each
// form holds, the request it sends, and whether it has changed. A secret is
// write-only, so a form never starts with its value: it holds what the user
// typed to replace it, or the choice to clear it.

type Saved<T> = NonNullable<T>
export type SavedHomeAssistant = Saved<ConnectionSettings['homeassistant']>
export type SavedMqtt = Saved<ConnectionSettings['mqtt']>

/** What the user did to a write-only value: left it, typed a new one, or asked to clear it. */
export interface SecretDraft {
  mode: 'keep' | 'replace' | 'clear'
  text: string
}

export const keptSecret = (): SecretDraft => ({ mode: 'keep', text: '' })

/**
 * What a save sends for a secret: undefined to keep it, null to clear it, or
 * the new text. Where nothing is saved the box is always open, so text typed
 * in it is a new value without pressing Replace first. An empty box never
 * replaces anything.
 */
export function secretChange(state: SecretState, draft: SecretDraft): string | null | undefined {
  if (draft.mode === 'clear') return state === 'not_set' ? undefined : null
  if (draft.mode === 'replace' || state === 'not_set') return draft.text === '' ? undefined : draft.text
  return undefined
}

/** What to say about a secret's state, never its value. */
export function secretStateLabel(state: SecretState): string {
  if (state === 'saved') return 'Set'
  if (state === 'environment') return 'Set in the environment (overrides what is saved here)'
  return 'Not set'
}

// Home Assistant ---------------------------------------------------------------

export interface HomeAssistantDraft {
  url: string
  token: SecretDraft
}

export function homeAssistantDraft(saved: SavedHomeAssistant | null): HomeAssistantDraft {
  return { url: saved?.url ?? '', token: keptSecret() }
}

/** The body of `PUT /api/settings/homeassistant`: the token is left out unless it was replaced. */
export function homeAssistantBody(saved: SavedHomeAssistant | null, draft: HomeAssistantDraft): HomeAssistantUpdate {
  const body: HomeAssistantUpdate = { url: draft.url.trim() }
  const token = secretChange(saved?.token ?? 'not_set', draft.token)
  if (typeof token === 'string') body.token = token
  return body
}

export function homeAssistantDirty(saved: SavedHomeAssistant | null, draft: HomeAssistantDraft): boolean {
  if (!saved) return draft.url.trim() !== '' || draft.token.text !== ''
  return draft.url.trim() !== saved.url || secretChange(saved.token, draft.token) !== undefined
}

/** Home Assistant can't be set up without a token. Null when the form has one (or one is saved). */
export function homeAssistantMissing(saved: SavedHomeAssistant | null, draft: HomeAssistantDraft): Record<string, string> {
  const missing: Record<string, string> = {}
  if (draft.url.trim() === '') missing.url = 'is needed'
  if ((saved?.token ?? 'not_set') === 'not_set' && draft.token.text === '') missing.token = 'is needed'
  return missing
}

// MQTT -----------------------------------------------------------------------------

export interface MqttDraft {
  url: string
  username: SecretDraft
  password: SecretDraft
  client_id: string
  discovery: boolean
  discovery_prefix: string
}

/** What MQTT starts with when it is set up from nothing: the config's own defaults. */
export const MQTT_DEFAULTS = { client_id: 'wallcal', discovery: true, discovery_prefix: 'homeassistant' } as const

export function mqttDraft(saved: SavedMqtt | null): MqttDraft {
  return {
    url: saved?.url ?? '',
    username: keptSecret(),
    password: keptSecret(),
    client_id: saved?.client_id ?? MQTT_DEFAULTS.client_id,
    discovery: saved?.discovery ?? MQTT_DEFAULTS.discovery,
    discovery_prefix: saved?.discovery_prefix ?? MQTT_DEFAULTS.discovery_prefix,
  }
}

/** The body of `PUT /api/settings/mqtt`: only what changed (all of it for a new setup), and no credential that wasn't touched. */
export function mqttBody(saved: SavedMqtt | null, draft: MqttDraft): MqttUpdate {
  const body: MqttUpdate = { url: draft.url.trim() }
  const username = secretChange(saved?.username ?? 'not_set', draft.username)
  if (username !== undefined) body.username = username
  const password = secretChange(saved?.password ?? 'not_set', draft.password)
  if (password !== undefined) body.password = password
  const clientId = draft.client_id.trim()
  if (clientId !== '' && clientId !== saved?.client_id) body.client_id = clientId
  if (draft.discovery !== (saved?.discovery ?? MQTT_DEFAULTS.discovery) || !saved) body.discovery = draft.discovery
  const prefix = draft.discovery_prefix.trim()
  if (prefix !== '' && prefix !== saved?.discovery_prefix) body.discovery_prefix = prefix
  return body
}

export function mqttDirty(saved: SavedMqtt | null, draft: MqttDraft): boolean {
  if (!saved) return draft.url.trim() !== '' || draft.username.text !== '' || draft.password.text !== ''
  const body = mqttBody(saved, draft)
  return body.url !== saved.url || Object.keys(body).length > 1
}

export function mqttMissing(draft: MqttDraft): Record<string, string> {
  return draft.url.trim() === '' ? { url: 'is needed' } : {}
}

// The PIN ----------------------------------------------------------------------------

/** What is wrong with a PIN as typed, or null when it is fine to send: 4 to 12 digits. */
export function pinProblem(pin: string): string | null {
  return PIN_PATTERN.test(pin) ? null : 'The PIN must be 4 to 12 digits'
}

// Refusals ------------------------------------------------------------------------------

export interface ConnectionFailure {
  /** The HTTP status, or null when the server never answered. */
  status: number | null
  message: string | null
  /** A 400's problem with each field of the body, by key. */
  fields: Record<string, string>
  /** A 400's problems that belong to no field, such as a feature that still needs Home Assistant. */
  problems: string[]
}

/** Reads a failed save: the status, and a 400's `ConnectionsRefusal` (in the error's `data.data`). */
export function connectionFailure(error: unknown): ConnectionFailure {
  const { status, message } = requestFailure(error)
  const fields: Record<string, string> = {}
  const problems: string[] = []
  const body = typeof error === 'object' && error !== null ? (error as { data?: { data?: unknown } | null }).data : null
  const refusal = body?.data
  if (status === 400 && typeof refusal === 'object' && refusal !== null) {
    const { fields: rawFields, problems: rawProblems } = refusal as { fields?: unknown, problems?: unknown }
    if (typeof rawFields === 'object' && rawFields !== null) {
      for (const [key, text] of Object.entries(rawFields)) {
        if (typeof text === 'string') fields[key] = text
      }
    }
    if (Array.isArray(rawProblems)) problems.push(...rawProblems.filter((problem): problem is string => typeof problem === 'string'))
  }
  return { status, message, fields, problems }
}
