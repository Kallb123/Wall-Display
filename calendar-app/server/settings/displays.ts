import { z } from 'zod'
import { PHOTO_SOURCES } from '../../shared/display'
import type { PhotoSource } from '../../shared/display'
import type { DisplaySetupStatus } from '../../shared/settings'
import { displayFields, displayInitialStateSchema, displayMonitorSchema, idField, personFields } from '../config/schema'
import type { AppConfig } from '../config/schema'
import type { RawConfig } from '../config/stored'
import { isRecord, parseSettingsBody, refusalFromProblems, SettingsRefusedError, UnknownItemError } from './refusal'
import type { SettingsChange } from './refusal'

// Displays, as the Displays tab adds, renames, sets up and removes them (issue
// 207). Pure, like people.ts: nothing here reads the environment or the
// database. A display's look and behaviour are its preferences (preferences.ts),
// which this file only copies from one display to a new one.

// Bodies ----------------------------------------------------------------------

/** `PUT /api/settings/displays/:id`: the display's name, where it starts and its monitor, without its id. `null` or left out is not set. */
export const displayBodySchema = z.strictObject({
  name: personFields.name,
  initial_state: displayInitialStateSchema.nullable().optional(),
  monitor: displayMonitorSchema.nullable().optional(),
})

/** `POST /api/settings/displays`: the same with an id, and the display whose preferences the new one starts with. */
export const displayCreateSchema = z.strictObject({
  id: idField,
  ...displayBodySchema.shape,
  copy_preferences_from: idField.optional(),
})

// Reading ---------------------------------------------------------------------

/** The photo sources a display can start on, in `PHOTO_SOURCES` order: those with a block, and `shared` while sharing is on (as the config's own check has it). */
function photoSourcesSetUp(config: Pick<AppConfig, 'photos' | 'share'>): PhotoSource[] {
  return PHOTO_SOURCES.filter(source => {
    if (source === 'shared') return config.share.enabled
    if (source === 'google') return false
    return config.photos?.[source] !== undefined
  })
}

/** Every display's setup, in config order, as the config in force has them. No secret is in it. */
export function displaySetupStatus(config: Pick<AppConfig, 'displays' | 'homeassistant' | 'photos' | 'share'>): DisplaySetupStatus {
  return {
    displays: config.displays.map(display => ({
      id: display.id,
      name: display.name,
      initial_state: display.initial_state ? { ...display.initial_state } : null,
      monitor: display.monitor ? { ...display.monitor } : null,
    })),
    homeassistant: config.homeassistant !== undefined,
    photos: config.photos !== undefined,
    photo_sources: photoSourcesSetUp(config),
  }
}

// Writing ---------------------------------------------------------------------

type Entry = Record<string, unknown>

function displaysOf(raw: RawConfig): Entry[] {
  return Array.isArray(raw.displays) ? raw.displays.filter(isRecord) : []
}

const stringsOf = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
const nameOf = (item: Entry): string => typeof item.name === 'string' ? item.name : String(item.id)

/** The setup keys of a body, left out when not set (and `initial_state` when it names nothing). */
function setupKeys(body: z.output<typeof displayBodySchema>): Entry {
  const entry: Entry = {}
  if (body.initial_state && Object.values(body.initial_state).some(value => value !== undefined)) {
    entry.initial_state = Object.fromEntries(Object.entries(body.initial_state).filter(([, value]) => value !== undefined))
  }
  if (body.monitor) entry.monitor = { ...body.monitor }
  return entry
}

/** Adds a display at the end of the list, with the defaults for its preferences or a copy of another display's. */
export function applyDisplayCreate(raw: RawConfig, input: unknown): SettingsChange {
  const body = parseSettingsBody(displayCreateSchema, input)
  const displays = displaysOf(raw)
  const fields: Record<string, string> = {}
  if (displays.some(display => display.id === body.id)) fields.id = 'is already the id of a display'
  const source = body.copy_preferences_from === undefined ? undefined : displays.find(display => display.id === body.copy_preferences_from)
  if (body.copy_preferences_from !== undefined && !source) fields.copy_preferences_from = `unknown display "${body.copy_preferences_from}"`
  if (Object.keys(fields).length > 0) throw new SettingsRefusedError({ fields, problems: [] })

  // The preferences are copied as written, so a key the source left at its default stays left out.
  const copied: Entry = {}
  if (source) {
    // `month_style` is the older name of `styles.month`, which a config may still be written with.
    for (const key of [...Object.keys(displayFields), 'month_style']) {
      if (source[key] !== undefined) copied[key] = structuredClone(source[key])
    }
  }
  const entry: Entry = { id: body.id, name: body.name, ...copied, ...setupKeys(body) }
  return { raw: { ...raw, displays: [...displays, entry] }, secrets: {}, refusal: problems => refusalFromProblems(problems, `displays[${displays.length}]`) }
}

/** Replaces the display's name, `initial_state` and `monitor`. Every other key stays as written. Throws `UnknownItemError` for an id that is not in the config. */
export function applyDisplayUpdate(raw: RawConfig, id: string, input: unknown): SettingsChange {
  const displays = displaysOf(raw)
  const index = displays.findIndex(display => display.id === id)
  if (index === -1) throw new UnknownItemError('display', id)

  const body = parseSettingsBody(displayBodySchema, input)
  const { initial_state: _initial, monitor: _monitor, ...kept } = displays[index]!
  const next: Entry = { ...kept, name: body.name, ...setupKeys(body) }
  return {
    raw: { ...raw, displays: displays.map((display, i) => i === index ? next : display) },
    secrets: {},
    refusal: problems => refusalFromProblems(problems, `displays[${index}]`),
  }
}

/**
 * What still names a display, in words that read after "is still": the timers
 * and triggers (from the config) and the tiles (`tileLabels`: the labels of the
 * saved tiles whose `displays` list it, which live in the database).
 */
export function whoUsesDisplay(raw: RawConfig, id: string, tileLabels: readonly string[]): string[] {
  const uses: string[] = []
  const timers = isRecord(raw.timers) && Array.isArray(raw.timers.entities) ? raw.timers.entities.filter(isRecord) : []
  for (const timer of timers) {
    if (stringsOf(timer.displays).includes(id)) uses.push(`in the displays of the timer ${String(timer.entity_id)}`)
  }
  const triggers = Array.isArray(raw.triggers) ? raw.triggers.filter(isRecord) : []
  for (const trigger of triggers) {
    if (stringsOf(trigger.displays).includes(id)) uses.push(`in the displays of the trigger ${String(trigger.id)}`)
  }
  for (const label of tileLabels) uses.push(`in the displays of the tile ${label}`)
  return uses
}

/**
 * Removes a display, unless it is the last or a timer, trigger or tile still
 * names it (`tileLabels`, as `whoUsesDisplay`). The route deletes the display's
 * stored state after the save.
 */
export function applyDisplayRemove(raw: RawConfig, id: string, tileLabels: readonly string[]): SettingsChange {
  const displays = displaysOf(raw)
  const display = displays.find(item => item.id === id)
  if (!display) throw new UnknownItemError('display', id)

  const name = nameOf(display)
  const problems = whoUsesDisplay(raw, id, tileLabels).map(use => `${name} is still ${use}`)
  if (displays.length === 1) problems.push(`${name} is the last display: there must be at least one`)
  if (problems.length > 0) throw new SettingsRefusedError({ fields: {}, problems })
  return { raw: { ...raw, displays: displays.filter(item => item !== display) }, secrets: {} }
}
