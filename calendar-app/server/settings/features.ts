import { z } from 'zod'
import type { CameraSettings, HomeAssistantFeatureSettings } from '../../shared/settings'
import { triggerBodySchema, triggerCreateSchema } from '../../shared/triggers'
import type { TriggerSettings } from '../../shared/triggers'
import { alarmSchema, cameraFields, timersSchema, weatherSchema } from '../config/schema'
import type { AppConfig } from '../config/schema'
import type { RawConfig } from '../config/stored'
import { isRecord, parseSettingsBody, refusalFromProblems, SettingsRefusedError, UnknownItemError } from './refusal'
import type { SettingsChange } from './refusal'

// The Home Assistant features, as the Home Assistant tab edits them (issue 207): the
// weather, the next alarm, kitchen timers, cameras and triggers. Pure, like
// people.ts: the routes hand in the stored config as written
// (`ConfigStore.raw()`) and save what comes back, and the store checks the
// whole config (a feature that needs Home Assistant, a display or camera that
// isn't there). A camera's address may carry a token for the feed, so it is
// write-only: only its host and path are read back.

type Entry = Record<string, unknown>

// Bodies ----------------------------------------------------------------------

/** `PUT /api/settings/weather`. */
export const weatherBodySchema = z.strictObject({
  entity_id: weatherSchema.shape.entity_id,
  poll_seconds: weatherSchema.shape.poll_seconds.unwrap().optional(),
})

/** `PUT /api/settings/alarm`. */
export const alarmBodySchema = z.strictObject({
  entity_id: alarmSchema.shape.entity_id,
  poll_seconds: alarmSchema.shape.poll_seconds.unwrap().optional(),
})

/** `PUT /api/settings/timers`. */
export const timersBodySchema = z.strictObject({
  entities: timersSchema.shape.entities,
  poll_seconds: timersSchema.shape.poll_seconds.unwrap().optional(),
  done_seconds: timersSchema.shape.done_seconds.unwrap().optional(),
})

/** `PUT /api/settings/cameras/:id`: the camera without its id. The address left out keeps the saved one. */
export const cameraBodySchema = z.strictObject({
  name: cameraFields.name,
  url: cameraFields.url.optional(),
  kind: cameraFields.kind.optional(),
})

/** `POST /api/settings/cameras`. */
export const cameraCreateSchema = z.strictObject({
  id: cameraFields.id,
  name: cameraFields.name,
  url: cameraFields.url,
  kind: cameraFields.kind.optional(),
})

// Reading ---------------------------------------------------------------------

/** `host:port/path` of an address: no scheme, credentials, query or fragment, which is where a token would be. */
export function cameraWhere(address: string): string | null {
  try {
    const url = new URL(address)
    if (!url.host) return null
    return `${url.host}${url.pathname === '/' ? '' : url.pathname}`
  } catch {
    return null
  }
}

/** A trigger from the config in force, written back as the YAML has it. */
function triggerSettings(trigger: AppConfig['triggers'][number]): TriggerSettings {
  const { when } = trigger
  return {
    id: trigger.id,
    when: when.kind === 'state'
      ? { entity_id: [...when.entity_ids], ...(when.from ? { from: [...when.from] } : {}), ...(when.to ? { to: [...when.to] } : {}) }
      : { event_type: when.event_type, ...(when.event_data ? { event_data: structuredClone(when.event_data) } : {}) },
    ...(trigger.displays ? { displays: [...trigger.displays] } : {}),
    actions: trigger.actions.map(action => structuredClone(action)),
  }
}

/** The Home Assistant features as the config in force has them, with what each camera was written as from `raw`. No address. */
export function homeAssistantFeatureSettings(
  config: Pick<AppConfig, 'homeassistant' | 'displays' | 'weather' | 'alarm' | 'timers' | 'cameras' | 'triggers'>,
  raw: RawConfig,
): HomeAssistantFeatureSettings {
  const written = Array.isArray(raw.cameras) ? raw.cameras.filter(isRecord) : []
  return {
    homeassistant: config.homeassistant !== undefined,
    displays: config.displays.map(({ id, name }) => ({ id, name })),
    weather: config.weather ? { entity_id: config.weather.entity_id, poll_seconds: config.weather.poll_seconds } : null,
    alarm: config.alarm ? { entity_id: config.alarm.entity_id, poll_seconds: config.alarm.poll_seconds } : null,
    timers: config.timers
      ? {
          entities: config.timers.entities.map(({ entity_id, displays }) => ({ entity_id, displays: displays ? [...displays] : null })),
          poll_seconds: config.timers.poll_seconds,
          done_seconds: config.timers.done_seconds,
        }
      : null,
    cameras: config.cameras.map((camera): CameraSettings => {
      const entry = written.find(item => item.id === camera.id) ?? {}
      return {
        id: camera.id,
        name: typeof entry.name === 'string' ? entry.name : null,
        kind: entry.kind === 'page' || entry.kind === 'image' || entry.kind === 'video' ? entry.kind : 'auto',
        shown_as: camera.kind,
        where: cameraWhere(camera.url),
      }
    }),
    triggers: config.triggers.map(triggerSettings),
  }
}

// Writing ---------------------------------------------------------------------

function withoutKey(raw: RawConfig, key: keyof RawConfig): RawConfig {
  const copy = { ...raw }
  Reflect.deleteProperty(copy, key)
  return copy
}

/** Only the keys that are set, so a key the body left out takes the config's default. */
function defined(entry: Entry): Entry {
  return Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined))
}

/** Sets up the weather, or changes it. */
export function applyWeather(raw: RawConfig, input: unknown): SettingsChange {
  const body = parseSettingsBody(weatherBodySchema, input)
  return { raw: { ...raw, weather: defined(body) }, secrets: {}, refusal: problems => refusalFromProblems(problems, 'weather') }
}

/** Sets up the next alarm, or changes it. */
export function applyAlarm(raw: RawConfig, input: unknown): SettingsChange {
  const body = parseSettingsBody(alarmBodySchema, input)
  return { raw: { ...raw, alarm: defined(body) }, secrets: {}, refusal: problems => refusalFromProblems(problems, 'alarm') }
}

/** Replaces the kitchen timers. */
export function applyTimers(raw: RawConfig, input: unknown): SettingsChange {
  const body = parseSettingsBody(timersBodySchema, input)
  const entities = body.entities.map(entity => defined({ entity_id: entity.entity_id, displays: entity.displays }))
  return {
    raw: { ...raw, timers: defined({ entities, poll_seconds: body.poll_seconds, done_seconds: body.done_seconds }) },
    secrets: {},
    refusal: problems => refusalFromProblems(problems, 'timers'),
  }
}

/** Turns the weather, the next alarm or the kitchen timers off. The config's own checks refuse the alarm while a display's night view shows it. */
export function removeFeature(raw: RawConfig, key: 'weather' | 'alarm' | 'timers'): SettingsChange {
  return { raw: withoutKey(raw, key), secrets: {} }
}

function camerasOf(raw: RawConfig): Entry[] {
  return Array.isArray(raw.cameras) ? raw.cameras.filter(isRecord) : []
}

function triggersOf(raw: RawConfig): Entry[] {
  return Array.isArray(raw.triggers) ? raw.triggers.filter(isRecord) : []
}

/** A camera as written: `auto` and a name left out are left out. */
function cameraEntry(id: string, body: { name?: string | undefined, url: string, kind?: string | undefined }): Entry {
  return defined({ id, name: body.name, url: body.url, kind: body.kind === 'auto' ? undefined : body.kind })
}

/** Adds a camera at the end of the list. */
export function applyCameraCreate(raw: RawConfig, input: unknown): SettingsChange {
  const body = parseSettingsBody(cameraCreateSchema, input)
  const cameras = camerasOf(raw)
  if (cameras.some(camera => camera.id === body.id)) throw new SettingsRefusedError({ fields: { id: 'is already the id of a camera' }, problems: [] })
  return {
    raw: { ...raw, cameras: [...cameras, cameraEntry(body.id, body)] },
    secrets: {},
    refusal: problems => refusalFromProblems(problems, `cameras[${cameras.length}]`),
  }
}

/** Replaces a camera's name, address and kind. The address left out keeps the saved one. */
export function applyCameraUpdate(raw: RawConfig, id: string, input: unknown): SettingsChange {
  const cameras = camerasOf(raw)
  const index = cameras.findIndex(camera => camera.id === id)
  if (index === -1) throw new UnknownItemError('camera', id)
  const body = parseSettingsBody(cameraBodySchema, input)
  const url = body.url ?? (typeof cameras[index]!.url === 'string' ? cameras[index]!.url : '')
  const next = cameraEntry(id, { ...body, url })
  return {
    raw: { ...raw, cameras: cameras.map((camera, i) => i === index ? next : camera) },
    secrets: {},
    refusal: problems => refusalFromProblems(problems, `cameras[${index}]`),
  }
}

/** The triggers whose actions show the camera. */
function triggersShowing(raw: RawConfig, cameraId: string): string[] {
  return triggersOf(raw)
    .filter(trigger => Array.isArray(trigger.actions) && trigger.actions.some(action => isRecord(action) && action.type === 'set_camera' && action.camera === cameraId))
    .map(trigger => String(trigger.id))
}

/** Removes a camera, unless a trigger still shows it. */
export function applyCameraRemove(raw: RawConfig, id: string): SettingsChange {
  const cameras = camerasOf(raw)
  const camera = cameras.find(item => item.id === id)
  if (!camera) throw new UnknownItemError('camera', id)
  const name = typeof camera.name === 'string' ? camera.name : id
  const problems = triggersShowing(raw, id).map(trigger => `${name} is still shown by the trigger ${trigger}`)
  if (problems.length > 0) throw new SettingsRefusedError({ fields: {}, problems })
  const rest = cameras.filter(item => item !== camera)
  return { raw: rest.length > 0 ? { ...raw, cameras: rest } : withoutKey(raw, 'cameras'), secrets: {} }
}

/** A trigger as written: `displays` left out is every display. */
function triggerEntry(id: string, body: z.output<typeof triggerBodySchema>): Entry {
  return defined({ id, when: defined({ ...body.when }), displays: body.displays, actions: body.actions })
}

/** Adds a trigger at the end of the list. It listens from the moment it is saved. */
export function applyTriggerCreate(raw: RawConfig, input: unknown): SettingsChange {
  const { id, ...body } = parseSettingsBody(triggerCreateSchema, input)
  const triggers = triggersOf(raw)
  if (triggers.some(trigger => trigger.id === id)) throw new SettingsRefusedError({ fields: { id: 'is already the id of a trigger' }, problems: [] })
  return {
    raw: { ...raw, triggers: [...triggers, triggerEntry(id, body)] },
    secrets: {},
    refusal: problems => refusalFromProblems(problems, `triggers[${triggers.length}]`),
  }
}

/** Replaces a trigger. */
export function applyTriggerUpdate(raw: RawConfig, id: string, input: unknown): SettingsChange {
  const triggers = triggersOf(raw)
  const index = triggers.findIndex(trigger => trigger.id === id)
  if (index === -1) throw new UnknownItemError('trigger', id)
  const body = parseSettingsBody(triggerBodySchema, input)
  const next = triggerEntry(id, body)
  return {
    raw: { ...raw, triggers: triggers.map((trigger, i) => i === index ? next : trigger) },
    secrets: {},
    refusal: problems => refusalFromProblems(problems, `triggers[${index}]`),
  }
}

/** Removes a trigger. */
export function applyTriggerRemove(raw: RawConfig, id: string): SettingsChange {
  const triggers = triggersOf(raw)
  if (!triggers.some(trigger => trigger.id === id)) throw new UnknownItemError('trigger', id)
  const rest = triggers.filter(trigger => trigger.id !== id)
  return { raw: rest.length > 0 ? { ...raw, triggers: rest } : withoutKey(raw, 'triggers'), secrets: {} }
}
