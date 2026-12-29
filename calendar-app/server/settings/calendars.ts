import { z } from 'zod'
import type { CalendarRule, CalendarRuleDay, CalendarSettings, CalendarSettingsStatus, IcsSourceSettings } from '../../shared/settings'
import { calendarFields, calendarRule, calendarSourceFields, idField } from '../config/schema'
import type { AppConfig, CalendarConfig } from '../config/schema'
import { isSecretRef, secretRef } from '../config/load'
import { secretNamesIn } from '../config/stored'
import type { RawConfig } from '../config/stored'
import { secretName, secretState } from './connections'
import type { Environment } from './connections'
import { isRecord, parseSettingsBody, refusalFromProblems, SettingsRefusedError, UnknownItemError } from './refusal'
import type { SettingsChange } from './refusal'

// Calendars, as the Calendars tab edits them (issue 207). Pure: nothing here
// reads the environment or the database. The routes hand in the stored config
// as written (`ConfigStore.raw()`) and pass what comes back to
// `ConfigStore.write`, which checks the whole config. An ICS address is a
// secret (a Google calendar's secret address is its password): it is written
// as a reference to a saved secret, and never read back, only its host.

// Bodies ----------------------------------------------------------------------

const icsSourceBody = z.strictObject({
  type: z.literal('ics'),
  /** Left out keeps the saved address. Its form is checked with the config, which knows where a relative `file:` starts from. */
  url: z.string({ error: 'must be an http:// or https:// URL, or a file: URL such as file:./family.ics' }).trim().min(1, 'must not be empty').optional(),
  poll_seconds: calendarSourceFields.pollSeconds.optional(),
})

const homeassistantSourceBody = z.strictObject({
  type: z.literal('homeassistant'),
  entity_id: calendarSourceFields.entityId,
  poll_seconds: calendarSourceFields.pollSeconds.optional(),
})

/** `PUT /api/settings/calendars/:id`: the calendar as written in the YAML, without its id, and with the ICS address write-only. */
export const calendarBodySchema = z.strictObject({
  name: calendarFields.name.optional(),
  person: calendarFields.person,
  icon: calendarFields.icon.optional(),
  colour: calendarFields.colour.optional(),
  casing: calendarFields.casing.optional(),
  detect_people: calendarFields.detect_people.optional(),
  detect_in: calendarFields.detect_in.optional(),
  strip_names: calendarFields.strip_names.optional(),
  rules: z.array(calendarRule).optional(),
  source: z.discriminatedUnion('type', [icsSourceBody, homeassistantSourceBody], { error: 'type must be "ics" or "homeassistant"' }),
})

/** `POST /api/settings/calendars`. */
export const calendarCreateSchema = z.strictObject({ id: idField, ...calendarBodySchema.shape })

type CalendarBodyParsed = z.output<typeof calendarBodySchema>

// Reading ---------------------------------------------------------------------

/** The address's host (`calendar.google.com`), or null for a `file:` address or one that does not parse. */
function hostOf(url: string): string | null {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.host : null
  } catch {
    return null
  }
}

function ruleSettings(rule: CalendarConfig['rules'][number]): CalendarRule {
  const out: CalendarRule = {}
  if (rule.match !== undefined) out.match = rule.match
  if (rule.people.length > 0) out.people = [...rule.people]
  if (rule.icon !== undefined) out.icon = rule.icon
  if (rule.casing !== undefined) out.casing = rule.casing
  if (rule.from !== undefined) out.from = rule.from
  if (rule.to !== undefined) out.to = rule.to
  if (rule.days !== undefined) out.days = [...rule.days] as CalendarRuleDay[]
  return out
}

/**
 * The calendars as the config in force has them, with the defaults filled in
 * and no secret: for an ICS source, whether an address is saved (`raw` says
 * whether it is a saved secret, or set in the environment) and its host.
 */
export function calendarSettings(config: Pick<AppConfig, 'calendars' | 'homeassistant'>, raw: RawConfig, env: Environment): CalendarSettingsStatus {
  const written = Array.isArray(raw.calendars) ? raw.calendars : []
  return {
    calendars: config.calendars.map((calendar, index): CalendarSettings => {
      const rawSource = isRecord(written[index]) && isRecord(written[index].source) ? written[index].source : {}
      const source: CalendarSettings['source'] = calendar.source.type === 'ics'
        ? ({ type: 'ics', url: secretState(rawSource.url, env), host: hostOf(calendar.source.url), poll_seconds: calendar.source.poll_seconds } satisfies IcsSourceSettings)
        : { type: 'homeassistant', entity_id: calendar.source.entity_id, poll_seconds: calendar.source.poll_seconds }
      return {
        id: calendar.id,
        ...(calendar.name !== undefined ? { name: calendar.name } : {}),
        person: calendar.person,
        ...(calendar.icon !== undefined ? { icon: calendar.icon } : {}),
        ...(calendar.colour !== undefined ? { colour: calendar.colour } : {}),
        ...(calendar.casing !== undefined ? { casing: calendar.casing } : {}),
        detect_people: calendar.detect_people,
        detect_in: [...calendar.detect_in],
        strip_names: calendar.strip_names,
        rules: calendar.rules.map(ruleSettings),
        source,
      }
    }),
    homeassistant: config.homeassistant !== undefined,
  }
}

// Writing ---------------------------------------------------------------------

type Entry = Record<string, unknown>

function calendarsOf(raw: RawConfig): Entry[] {
  return Array.isArray(raw.calendars) ? raw.calendars.filter(isRecord) : []
}

/** A calendar's name as the wall shows it. */
const nameOf = (calendar: Entry): string => typeof calendar.name === 'string' ? calendar.name : String(calendar.id)

/**
 * The calendar as it is written in the config: keys the body left out are
 * left out, so the config's defaults apply. A rule is kept as the body had it,
 * as one with only an icon or a casing must have no `people` at all.
 */
function entryOf(id: string, body: CalendarBodyParsed, source: Entry): Entry {
  const rules = body.rules?.map(rule => rule.people.length === 0 ? Object.fromEntries(Object.entries(rule).filter(([key]) => key !== 'people')) : rule)
  const entry: Entry = {
    id,
    name: body.name,
    person: body.person,
    icon: body.icon,
    colour: body.colour,
    casing: body.casing,
    detect_people: body.detect_people,
    detect_in: body.detect_in,
    strip_names: body.strip_names,
    rules: rules !== undefined && rules.length > 0 ? rules : undefined,
    source,
  }
  return Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined))
}

/** The source as written, and the secret to set. An address left out keeps the saved one. Throws `SettingsRefusedError` when there is none. */
function sourceOf(raw: RawConfig, id: string, current: Entry | undefined, body: CalendarBodyParsed['source']): { source: Entry, secrets: Record<string, string | null> } {
  const pollSeconds = body.poll_seconds === undefined ? {} : { poll_seconds: body.poll_seconds }
  if (body.type === 'homeassistant') return { source: { type: 'homeassistant', entity_id: body.entity_id, ...pollSeconds }, secrets: {} }

  const rawCurrent = isRecord(current?.source) && current.source.type === 'ics' ? current.source.url : undefined
  if (body.url === undefined) {
    if (rawCurrent === undefined) throw new SettingsRefusedError({ fields: { 'source.url': 'is needed, as none is saved yet' }, problems: [] })
    return { source: { type: 'ics', url: rawCurrent, ...pollSeconds }, secrets: {} }
  }
  // The name the calendar already refers to (a YAML `!secret family_ics_url`), unless another calendar shares it: the secret is this calendar's own.
  const sharedWithOthers = isSecretRef(rawCurrent) && calendarsOf(raw).some(calendar => calendar !== current && secretNamesIn(calendar).has(rawCurrent.$secret.trim()))
  const name = secretName(sharedWithOthers ? undefined : rawCurrent, `calendar_${id.replaceAll('-', '_')}_url`, raw)
  return { source: { type: 'ics', url: secretRef(name), ...pollSeconds }, secrets: { [name]: body.url } }
}

/** The config's problems with the calendar at `index`, by body path: a Home Assistant source with no Home Assistant is the `source.type`'s. */
const refusalFor = (index: number) => (problems: readonly string[]) => refusalFromProblems(problems, `calendars[${index}]`, { source: 'source.type' })

/** Adds a calendar at the end of the list. */
export function applyCalendarCreate(raw: RawConfig, input: unknown): SettingsChange {
  const body = parseSettingsBody(calendarCreateSchema, input)
  const calendars = calendarsOf(raw)
  const taken = calendars.find(calendar => calendar.id === body.id)
  if (taken) throw new SettingsRefusedError({ fields: { id: `is already the id of the ${nameOf(taken)} calendar` }, problems: [] })
  const { source, secrets } = sourceOf(raw, body.id, undefined, body.source)
  return { raw: { ...raw, calendars: [...calendars, entryOf(body.id, body, source)] }, secrets, refusal: refusalFor(calendars.length) }
}

/** Replaces a calendar (its id stays). Throws `UnknownItemError` for one that is not in the config. */
export function applyCalendarUpdate(raw: RawConfig, id: string, input: unknown): SettingsChange {
  const calendars = calendarsOf(raw)
  const index = calendars.findIndex(calendar => calendar.id === id)
  if (index === -1) throw new UnknownItemError('calendar', id)

  const body = parseSettingsBody(calendarBodySchema, input)
  const { source, secrets } = sourceOf(raw, id, calendars[index], body.source)
  return {
    raw: { ...raw, calendars: calendars.map((calendar, i) => i === index ? entryOf(id, body, source) : calendar) },
    secrets,
    refusal: refusalFor(index),
  }
}

/** Removes a calendar. Its events go with it when the stores hear of the change, and its address, if nothing else uses it, is forgotten. */
export function applyCalendarRemove(raw: RawConfig, id: string): SettingsChange {
  const calendars = calendarsOf(raw)
  if (!calendars.some(calendar => calendar.id === id)) throw new UnknownItemError('calendar', id)
  return { raw: { ...raw, calendars: calendars.filter(calendar => calendar.id !== id) }, secrets: {} }
}
