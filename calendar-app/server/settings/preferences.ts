import { z } from 'zod'
import { DISPLAY_PREFERENCE_KEYS, SHARED_PREFERENCE_KEYS } from '../../shared/settings'
import { STYLES } from '../../shared/styles'
import type { DisplayPreferenceKey, DisplayPreferences, PersonPreferences, SharedPreferenceKey, SharedPreferences } from '../../shared/settings'
import { displayFields, personFields, sharedFields } from '../config/schema'
import type { AppConfig, DisplayConfig } from '../config/schema'

// The preferences the settings page can change (PR 5.6), kept apart from the
// store so every rule is testable on its own. Pure: nothing here reads a file
// or the database. A preference is a part of the config, so reading one pulls
// it out of the config, checking one uses the config's own field schemas, and
// saving one writes it into the config as the database keeps it (issue 207).

/** What a save changes, key by key. Every key is optional. */
export type DisplayOverrides = Partial<DisplayPreferences>
export type SharedOverrides = Partial<SharedPreferences>
/** A person's colour and initial: all the settings page could save about a person before issue 207, and so all a saved row can hold. Their name and aliases are edited as part of the config (`server/settings/people.ts`). */
export type PersonOverrides = Partial<Pick<PersonPreferences, 'colour' | 'initial'>>
const LEGACY_PERSON_KEYS = ['colour', 'initial'] as const

/** A message per key that is refused. `_` stands for a problem with the body as a whole. */
export type Fields = Record<string, string>

/** The photo interval shown when the config has no `photos` block (the schema's default), so the page has something to show. */
export const DEFAULT_PHOTO_INTERVAL_SECONDS = 60

// Reading ---------------------------------------------------------------------

export function readDisplayPreferences(display: DisplayConfig): DisplayPreferences {
  return {
    theme: display.theme,
    highlight_font: display.highlight_font,
    style: display.style,
    styles: { ...display.styles },
    week_start: display.week_start,
    month_return_minutes: display.month_return_minutes,
    week_hours: { from: display.week_hours.from, to: display.week_hours.to },
    day_parts: { afternoon: display.day_parts.afternoon, evening: display.day_parts.evening },
    weather_on_dates: { month: display.weather_on_dates.month, week: display.weather_on_dates.week, week_parts: display.weather_on_dates.week_parts, agenda: display.weather_on_dates.agenda },
    weather_animations: { ...display.weather_animations },
    wind_above: display.wind_above,
    wind_unit: display.wind_unit,
    show_locations: display.show_locations,
    burn_in: display.burn_in,
    motion: display.motion,
    takeover_art: display.takeover_art,
    night_text: display.night_text,
    orientation: display.orientation,
    schedule: display.schedule,
    resume_after_minutes: display.resume_after_minutes,
  }
}

export function readSharedPreferences(config: AppConfig): SharedPreferences {
  const { auto_presence: presence, auto_brightness: brightness } = config.policies
  return {
    photo_interval_seconds: config.photos?.interval_seconds ?? DEFAULT_PHOTO_INTERVAL_SECONDS,
    off_after_minutes: presence.off_after_minutes,
    quiet_hours: presence.quiet_hours ? { from: presence.quiet_hours.from, to: presence.quiet_hours.to } : null,
    night_action: brightness.night_action,
    night_layout: brightness.night_layout ?? null,
    night_below_lux: brightness.night_below_lux ?? null,
    night_above_lux: brightness.night_above_lux ?? null,
    min_step: brightness.min_step,
    smoothing_seconds: brightness.smoothing_seconds,
  }
}

// Checking one key ------------------------------------------------------------

// A key can also be set to null where the config can leave it out: no quiet hours, no threshold.
const displaySchemas: Record<DisplayPreferenceKey, z.ZodType> = {
  theme: displayFields.theme,
  highlight_font: displayFields.highlight_font,
  style: displayFields.style,
  styles: displayFields.styles,
  week_start: displayFields.week_start,
  month_return_minutes: displayFields.month_return_minutes,
  week_hours: displayFields.week_hours,
  day_parts: displayFields.day_parts,
  weather_on_dates: displayFields.weather_on_dates,
  weather_animations: displayFields.weather_animations,
  wind_above: displayFields.wind_above,
  wind_unit: displayFields.wind_unit,
  show_locations: displayFields.show_locations,
  burn_in: displayFields.burn_in,
  motion: displayFields.motion,
  takeover_art: displayFields.takeover_art,
  night_text: displayFields.night_text,
  orientation: displayFields.orientation,
  schedule: displayFields.schedule,
  resume_after_minutes: displayFields.resume_after_minutes,
}

const sharedSchemas: Record<SharedPreferenceKey, z.ZodType> = {
  photo_interval_seconds: sharedFields.photo_interval_seconds,
  off_after_minutes: sharedFields.off_after_minutes,
  quiet_hours: sharedFields.quiet_hours.nullable(),
  night_action: sharedFields.night_action,
  night_layout: sharedFields.night_layout.nullable(),
  night_below_lux: sharedFields.night_below_lux.nullable(),
  night_above_lux: sharedFields.night_above_lux.nullable(),
  min_step: sharedFields.min_step,
  smoothing_seconds: sharedFields.smoothing_seconds,
}

const personSchemas: Record<(typeof LEGACY_PERSON_KEYS)[number], z.ZodType> = {
  colour: personFields.colour,
  initial: personFields.initial,
}

/** What a display's preferences can be set to, key by key, for `GET /api/schemas/display_preferences`. Every key may be left out. */
export const displayPreferencesSchema = z.strictObject(displaySchemas).partial()

/** The same for the preferences every display shares. */
export const sharedPreferencesSchema = z.strictObject(sharedSchemas).partial()

/** The first problem zod found, in a short phrase that reads after the key's name: "must be ...". */
function describeIssue(issue: z.core.$ZodIssue): string {
  const where = issue.path.length > 0 ? `${issue.path.join('.')} ` : ''
  switch (issue.code) {
    case 'invalid_type':
      return `${where}must be ${issue.expected === 'object' ? 'an object' : `a ${issue.expected}`}`
    case 'invalid_value':
      return `${where}must be one of ${issue.values.map(String).join(', ')}`
    case 'unrecognized_keys':
      return `${where}has no ${issue.keys.map(key => `"${key}"`).join(' or ')} setting`
    case 'custom':
      // Custom messages (the config's own) already say what they are about.
      return issue.message
    default:
      return `${where}${issue.message}`
  }
}

function checkValue(schemas: Record<string, z.ZodType>, key: string, value: unknown): { ok: true, value: unknown } | { ok: false, message: string } {
  const result = schemas[key]!.safeParse(value)
  return result.success ? { ok: true, value: result.data } : { ok: false, message: describeIssue(result.error.issues[0]!) }
}

// Reading a request body -----------------------------------------------------

export type ParsedUpdate<T> = { ok: true, set: Partial<T> } | { ok: false, fields: Fields }

function parseUpdate<T>(update: unknown, keys: readonly string[], schemas: Record<string, z.ZodType>): ParsedUpdate<T> {
  const fields: Fields = {}
  if (typeof update !== 'object' || update === null || Array.isArray(update)) {
    return { ok: false, fields: { _: 'the body must be an object with "set"' } }
  }
  const body = update as Record<string, unknown>
  for (const key of Object.keys(body)) {
    if (key !== 'set') fields[key] = 'is not part of the body (use "set")'
  }

  const set: Record<string, unknown> = {}
  if (typeof body.set !== 'object' || body.set === null || Array.isArray(body.set)) {
    fields._ = '"set" must be an object of preferences to save'
  } else {
    for (const [key, value] of Object.entries(body.set)) {
      if (!keys.includes(key)) {
        fields[key] = 'is not a preference that can be changed here'
        continue
      }
      const checked = checkValue(schemas, key, value)
      if (checked.ok) set[key] = checked.value
      else fields[key] = checked.message
    }
  }

  if (Object.keys(fields).length > 0) return { ok: false, fields }
  return { ok: true, set: set as Partial<T> }
}

export function parseDisplayUpdate(update: unknown): ParsedUpdate<DisplayPreferences> {
  return parseUpdate<DisplayPreferences>(update, DISPLAY_PREFERENCE_KEYS, displaySchemas)
}

export function parseSharedUpdate(update: unknown): ParsedUpdate<SharedPreferences> {
  return parseUpdate<SharedPreferences>(update, SHARED_PREFERENCE_KEYS, sharedSchemas)
}

// Rules across keys -----------------------------------------------------------

/** What the cross-field rules need to know about the config the preferences sit on. */
export interface Capabilities {
  /** The config has an `alarm` block. */
  alarm: boolean
  /** The config has a `photos` block. */
  photos: boolean
}

export function capabilitiesOf(config: Pick<AppConfig, 'alarm' | 'photos'>): Capabilities {
  return { alarm: config.alarm !== undefined, photos: config.photos !== undefined }
}

/**
 * The rules that look at more than one value, for one display's whole set.
 * Messages go under the key the page shows them against. (`week_hours.from`
 * before `to`, and `day_parts.afternoon` before `evening`, are part of the field's own schema, as both are in the one value.)
 */
export function checkDisplayValues(values: DisplayPreferences, capabilities: Pick<Capabilities, 'alarm'>): Fields {
  const fields: Fields = {}
  if (values.night_text === 'next_alarm' && !capabilities.alarm) {
    fields.night_text = 'is next_alarm, but there is no "alarm" block in the config (it needs the entity_id of the Home Assistant entity that holds the next alarm)'
  }
  return fields
}

/** The same for the shared set. `overridden` says which keys hold a saved change, as the photo interval only counts when there is one. */
export function checkSharedValues(values: SharedPreferences, capabilities: Pick<Capabilities, 'photos'>, overridden: readonly string[]): Fields {
  const fields: Fields = {}
  if (overridden.includes('photo_interval_seconds') && !capabilities.photos) {
    fields.photo_interval_seconds = 'can\'t be set, as the config has no "photos" block'
  }
  if (values.quiet_hours && values.quiet_hours.from === values.quiet_hours.to) {
    fields.quiet_hours = 'from and to must differ (turn quiet hours off for none)'
  }
  if (values.night_action !== 'none' && values.night_below_lux === null) {
    fields.night_below_lux = `is needed when night_action is ${values.night_action} (the room counts as dark below it)`
  }
  if (values.night_above_lux !== null) {
    if (values.night_below_lux === null) {
      fields.night_above_lux = 'needs night_below_lux as well (the room counts as dark below that, and light again from here)'
    } else if (values.night_above_lux <= values.night_below_lux) {
      fields.night_above_lux = 'must be more than night_below_lux (the room counts as light again from here)'
    }
  }
  return fields
}

/** `base` with `overrides` on top: the values in force. */
export function applyDisplayOverrides(base: DisplayPreferences, overrides: DisplayOverrides): DisplayPreferences {
  return { ...base, ...overrides }
}

export function applySharedOverrides(base: SharedPreferences, overrides: SharedOverrides): SharedPreferences {
  return { ...base, ...overrides }
}

/** The overrides for `keys` only, in key order, so what is stored and listed does not depend on the order they were saved in. */
export function inKeyOrder<T extends object>(overrides: T, keys: readonly string[]): T {
  return Object.fromEntries(keys.filter(key => key in overrides).map(key => [key, (overrides as Record<string, unknown>)[key]])) as T
}

export function validateDisplayOverrides(config: DisplayConfig, overrides: DisplayOverrides, capabilities: Pick<Capabilities, 'alarm'>): Fields {
  return checkDisplayValues(applyDisplayOverrides(readDisplayPreferences(config), overrides), capabilities)
}

export function validateSharedOverrides(config: AppConfig, overrides: SharedOverrides): Fields {
  return checkSharedValues(applySharedOverrides(readSharedPreferences(config), overrides), capabilitiesOf(config), Object.keys(overrides))
}

// Loading what was stored -----------------------------------------------------

/**
 * Keeps the stored keys that still fit the config. Each key is checked on its
 * own (is it a known key, is the value one the config's schema takes) and then
 * with the others (the cross-field rules). A key that fails is left out and
 * named in `ignored`, with why. A stored `night_action` that needs a
 * `night_below_lux` stored beside it is fine whichever was written first, so
 * keys are let in over as many passes as it takes.
 */
function keepWhatFits<T extends object>(
  stored: Record<string, unknown>,
  keys: readonly string[],
  schemas: Record<string, z.ZodType>,
  problemsWith: (accepted: Partial<T>) => Fields,
): { kept: Partial<T>, ignored: { key: string, reason: string }[] } {
  const ignored: { key: string, reason: string }[] = []
  const pending = new Map<string, unknown>()
  for (const [key, value] of Object.entries(stored)) {
    if (!keys.includes(key)) {
      ignored.push({ key, reason: 'is not a preference that can be changed' })
      continue
    }
    const checked = checkValue(schemas, key, value)
    if (checked.ok) pending.set(key, checked.value)
    else ignored.push({ key, reason: checked.message })
  }

  let kept: Record<string, unknown> = {}
  let progressed = true
  while (progressed && pending.size > 0) {
    progressed = false
    for (const [key, value] of [...pending]) {
      const trial = inKeyOrder({ ...kept, [key]: value }, keys)
      if (Object.keys(problemsWith(trial as Partial<T>)).length === 0) {
        kept = trial
        pending.delete(key)
        progressed = true
      }
    }
  }
  for (const key of pending.keys()) {
    const reason = Object.values(problemsWith(inKeyOrder({ ...kept, [key]: pending.get(key) }, keys) as Partial<T>))[0] ?? 'does not fit the config'
    ignored.push({ key, reason })
  }
  return { kept: kept as Partial<T>, ignored }
}

/**
 * Rows saved before PR 5.7a may hold `month_style`, which is now `styles.month`.
 * It is read as that, under any stored `styles` (a stored `styles.month` wins),
 * and left out of the result, so the next save of the row writes `styles` and
 * never `month_style` again. A value that is not a style is left as it is, to
 * be ignored with the keys that are not preferences.
 */
export function foldStoredMonthStyle(stored: Record<string, unknown>): Record<string, unknown> {
  const { month_style: monthStyle, ...rest } = stored
  const own = rest.styles
  const canFold = (STYLES as readonly unknown[]).includes(monthStyle) && (own === undefined || (typeof own === 'object' && own !== null && !Array.isArray(own)))
  if (!canFold) return stored
  return { ...rest, styles: { month: monthStyle, ...(own as object | undefined) } }
}

export function keepDisplayOverridesThatFit(stored: Record<string, unknown>, config: DisplayConfig, capabilities: Pick<Capabilities, 'alarm'>) {
  return keepWhatFits<DisplayPreferences>(foldStoredMonthStyle(stored), DISPLAY_PREFERENCE_KEYS, displaySchemas, accepted => validateDisplayOverrides(config, accepted, capabilities))
}

export function keepSharedOverridesThatFit(stored: Record<string, unknown>, config: AppConfig) {
  return keepWhatFits<SharedPreferences>(stored, SHARED_PREFERENCE_KEYS, sharedSchemas, accepted => validateSharedOverrides(config, accepted))
}

/** For the copy of the preferences saved before issue 207. A person's two keys don't depend on each other or on the rest of the config, so only each value is checked. */
export function keepPersonOverridesThatFit(stored: Record<string, unknown>) {
  return keepWhatFits<PersonOverrides>(stored, LEGACY_PERSON_KEYS, personSchemas, () => ({}))
}

// Writing into the stored config ---------------------------------------------

// The preferences are parts of the config, so a save writes them into the
// config as it is stored (issue 207): the config as written, before defaults,
// which `ConfigStore.write` then checks as a whole. These change `raw` in place:
// pass a copy (`ConfigStore.raw()` gives one).

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** `parent[key]` as an object to write into, made (or replaced, if it is not an object) when it is not there. */
function child(parent: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = parent[key]
  if (isRecord(value)) return value
  const made: Record<string, unknown> = {}
  parent[key] = made
  return made
}

/** Sets `key`, or removes it for null, which is how the config leaves out a setting that has no value. */
function setOrRemove(holder: Record<string, unknown>, key: string, value: unknown): void {
  if (value === null) Reflect.deleteProperty(holder, key)
  else holder[key] = structuredClone(value)
}

function findById(list: unknown, id: string): Record<string, unknown> | undefined {
  return Array.isArray(list) ? list.find((item): item is Record<string, unknown> => isRecord(item) && item.id === id) : undefined
}

/** Writes a display's preferences into `raw`. Throws `Error` when `raw` has no such display. */
export function writeDisplayPreferences(raw: Record<string, unknown>, displayId: string, values: Partial<DisplayPreferences>): void {
  const display = findById(raw.displays, displayId)
  if (!display) throw new Error(`The config has no display "${displayId}"`)
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue
    // `schedule` is the one display preference that is null when it is set to nothing, and the config writes it so.
    display[key] = structuredClone(value)
    // `month_style` is the older name for `styles.month`, and the config refuses both at once.
    if (key === 'styles') delete display.month_style
  }
}

/** Writes the preferences every display shares into `raw`: the photo interval, and the presence and brightness policies. */
export function writeSharedPreferences(raw: Record<string, unknown>, values: Partial<SharedPreferences>): void {
  for (const [key, value] of Object.entries(values) as [SharedPreferenceKey, unknown][]) {
    if (value === undefined) continue
    switch (key) {
      case 'photo_interval_seconds':
        // Without a photos block there is no photo interval to set; checkSharedValues refuses it first.
        if (isRecord(raw.photos)) raw.photos.interval_seconds = value
        break
      case 'off_after_minutes':
      case 'quiet_hours':
        setOrRemove(child(child(raw, 'policies'), 'auto_presence'), key, value)
        break
      case 'night_action':
      case 'night_layout':
      case 'night_below_lux':
      case 'night_above_lux':
      case 'min_step':
      case 'smoothing_seconds':
        setOrRemove(child(child(raw, 'policies'), 'auto_brightness'), key, value)
        break
    }
  }
}

/** Writes a person's colour and initial into `raw`. Throws `Error` when `raw` has no such person. */
export function writePersonPreferences(raw: Record<string, unknown>, personId: string, values: PersonOverrides): void {
  const person = findById(raw.people, personId)
  if (!person) throw new Error(`The config has no person "${personId}"`)
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) person[key] = value
  }
}

/** Saved preferences, as kept before issue 207 on top of config.yaml: per display id, the shared ones, and per person id. */
export interface Overrides {
  displays: Readonly<Record<string, DisplayOverrides>>
  shared: SharedOverrides
  people: Readonly<Record<string, PersonOverrides>>
}

/** Writes saved preferences into `raw`, as the one-time copy of the config does with the ones saved before it. */
export function writeOverrides(raw: Record<string, unknown>, overrides: Overrides): void {
  for (const [displayId, values] of Object.entries(overrides.displays)) {
    if (findById(raw.displays, displayId)) writeDisplayPreferences(raw, displayId, values)
  }
  writeSharedPreferences(raw, overrides.shared)
  for (const [personId, values] of Object.entries(overrides.people)) {
    if (findById(raw.people, personId)) writePersonPreferences(raw, personId, values)
  }
}

/** For the bus event: whether two sets of values are the same. The values are plain JSON. */
export function sameValues(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** The refusal's message, in a sentence. */
export function refusalMessage(fields: Fields): string {
  const entries = Object.entries(fields)
  return `Preferences not saved: ${entries.map(([key, message]) => key === '_' || message.startsWith(key) ? message : `${key} ${message}`).join('; ')}`
}
