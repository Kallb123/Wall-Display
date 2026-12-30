import { z } from 'zod'
import { CASINGS, CASING_MESSAGE } from '../../shared/casing'
import type { Casing } from '../../shared/casing'
import { isSingleEmoji } from '../../shared/emoji'
import { EVENT_COLOUR_MESSAGE, EVENT_COLOUR_PATTERN } from '../../shared/event-colour'
import { WEEKDAYS } from '../../shared/schedule-windows'
import type { CalendarBody, CalendarCreate, CalendarRule, CalendarRuleDay, CalendarSettings, PeopleStatus, SecretState } from '../../shared/settings'
import { keptSecret, secretChange } from './connections'
import type { SecretDraft } from './connections'
import { eventColourDraft } from './eventStyles'

// The logic behind the Calendars tab's editor (issue 207): what the form
// holds, the body a save sends, whether anything changed, the checks the form
// makes before it asks the server, and where a refusal's problems belong. The
// names all say calendar or rule, because Nuxt auto-imports every export of
// app/utils into one namespace.

export const CALENDAR_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/

/** The config's defaults for how often a calendar is read, in seconds. */
export const CALENDAR_POLL_DEFAULTS = { ics: 120, homeassistant: 300 } as const
export const CALENDAR_MIN_POLL_SECONDS = 30

export type CalendarSourceType = 'ics' | 'homeassistant'
/** Name detection as a choice: off, names at the start of a title or description line, or anywhere in them. */
export type CalendarDetect = 'off' | 'edges' | 'anywhere'
export type CalendarDetectIn = 'title' | 'description'
export type CalendarPollUnit = 'seconds' | 'minutes'

export const CALENDAR_DAY_LABELS: Record<CalendarRuleDay, string> = {
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun',
}

export const CALENDAR_DETECT_LABELS: Record<CalendarDetect, string> = {
  off: 'Off',
  edges: 'At the start',
  anywhere: 'Anywhere',
}

export const CALENDAR_SOURCE_LABELS: Record<CalendarSourceType, string> = {
  ics: 'ICS feed',
  homeassistant: 'Home Assistant',
}

// The draft ----------------------------------------------------------------------------

/** One rule as the form holds it: every field text or a list, nothing parsed. */
export interface CalendarRuleDraft {
  /** Tells rules apart as they move, not part of the body. */
  key: number
  match: string
  from: string
  to: string
  days: CalendarRuleDay[]
  /** Person and group ids. */
  people: string[]
  icon: string
  /** Empty to leave titles the casing they have. */
  casing: Casing | ''
}

export interface CalendarDraft {
  id: string
  /** Once the id has been typed in, it stops following the name. */
  idTouched: boolean
  name: string
  icon: string
  /** The background of its events: `#RRGGBB`, `transparent`, or empty for their people's colours. */
  colour: string
  /** How its titles are written, or empty for as they are. */
  casing: Casing | ''
  person: string
  sourceType: CalendarSourceType
  /** What was done to the ICS address: left, or a new one typed. */
  url: SecretDraft
  entityId: string
  /** The check interval as typed, in `pollUnit`. */
  poll: string
  pollUnit: CalendarPollUnit
  detect: CalendarDetect
  detectIn: CalendarDetectIn[]
  stripNames: boolean
  rules: CalendarRuleDraft[]
}

let ruleKeys = 0

export function newCalendarRuleDraft(rule: CalendarRule = {}): CalendarRuleDraft {
  return {
    key: ++ruleKeys,
    match: rule.match ?? '',
    from: rule.from ?? '',
    to: rule.to ?? '',
    days: rule.days ? WEEKDAYS.filter(day => rule.days!.includes(day)) : [],
    people: [...(rule.people ?? [])],
    icon: rule.icon ?? '',
    casing: rule.casing ?? '',
  }
}

/** A check interval as the form holds it: whole minutes when it is, else seconds. */
export function calendarPollFields(seconds: number): { poll: string, pollUnit: CalendarPollUnit } {
  return seconds >= 60 && seconds % 60 === 0
    ? { poll: String(seconds / 60), pollUnit: 'minutes' }
    : { poll: String(seconds), pollUnit: 'seconds' }
}

/** The seconds a typed interval means, or null when it is not a whole number above zero. */
export function calendarPollSeconds(poll: string, unit: CalendarPollUnit): number | null {
  const text = poll.trim()
  if (!/^\d+$/.test(text)) return null
  const seconds = Number(text) * (unit === 'minutes' ? 60 : 1)
  return seconds > 0 ? seconds : null
}

const detectOf = (value: CalendarSettings['detect_people']): CalendarDetect => value === 'anywhere' ? 'anywhere' : value ? 'edges' : 'off'

/** A new calendar's form: an ICS feed with the config's defaults, for `person` until another is picked. */
export function newCalendarDraft(person: string): CalendarDraft {
  return {
    id: '',
    idTouched: false,
    name: '',
    icon: '',
    colour: '',
    casing: '',
    person,
    sourceType: 'ics',
    url: keptSecret(),
    entityId: '',
    ...calendarPollFields(CALENDAR_POLL_DEFAULTS.ics),
    detect: 'edges',
    detectIn: ['title', 'description'],
    stripNames: false,
    rules: [],
  }
}

/** The form for a saved calendar. Its ICS address is never in it: that is write-only. */
export function calendarDraft(saved: CalendarSettings): CalendarDraft {
  const { source } = saved
  return {
    id: saved.id,
    idTouched: true,
    name: saved.name ?? '',
    icon: saved.icon ?? '',
    colour: eventColourDraft(saved.colour),
    casing: saved.casing ?? '',
    person: saved.person,
    sourceType: source.type,
    url: keptSecret(),
    entityId: source.type === 'homeassistant' ? source.entity_id : '',
    ...calendarPollFields(source.poll_seconds),
    detect: detectOf(saved.detect_people),
    detectIn: [...saved.detect_in],
    stripNames: saved.strip_names,
    rules: saved.rules.map(rule => newCalendarRuleDraft(rule)),
  }
}

/** The state of the ICS address a save would change: what is saved, or none for a new calendar or one that read from Home Assistant. */
export function calendarUrlState(saved: CalendarSettings | null): SecretState {
  return saved?.source.type === 'ics' ? saved.source.url : 'not_set'
}

/** Changes the source type; an interval still at the old type's default moves to the new one's. */
export function calendarSetSourceType(draft: CalendarDraft, type: CalendarSourceType): void {
  if (draft.sourceType === type) return
  if (calendarPollSeconds(draft.poll, draft.pollUnit) === CALENDAR_POLL_DEFAULTS[draft.sourceType]) {
    Object.assign(draft, calendarPollFields(CALENDAR_POLL_DEFAULTS[type]))
  }
  draft.sourceType = type
}

// The id ------------------------------------------------------------------------------------

/** A slug for a name ("Family calendar" is `family-calendar`), made different from the ids `taken`; empty when the name has no letters or digits. */
export function calendarIdFromName(name: string, taken: readonly string[]): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (slug === '') return ''
  let candidate = slug
  for (let n = 2; taken.includes(candidate); n++) candidate = `${slug}-${n}`
  return candidate
}

/** Follows the name with the id, until the id has been typed in. */
export function calendarFollowName(draft: CalendarDraft, taken: readonly string[]): void {
  if (!draft.idTouched) draft.id = calendarIdFromName(draft.name, taken)
}

// The body ----------------------------------------------------------------------------------

function ruleBody(draft: CalendarRuleDraft): CalendarRule {
  const rule: CalendarRule = {}
  if (draft.match.trim() !== '') rule.match = draft.match
  if (draft.people.length > 0) rule.people = [...draft.people]
  if (draft.icon.trim() !== '') rule.icon = draft.icon.trim()
  if (draft.casing !== '') rule.casing = draft.casing
  if (draft.from !== '') rule.from = draft.from
  if (draft.to !== '') rule.to = draft.to
  if (draft.days.length > 0) rule.days = WEEKDAYS.filter(day => draft.days.includes(day))
  return rule
}

/**
 * The body of `PUT /api/settings/calendars/:id`: the whole calendar, every
 * setting written out (so what is sent is what is shown in the Code view),
 * except a name, icon, colour or casing left empty. The ICS address is there only when a new
 * one was typed: left out, the server keeps the saved one.
 */
export function calendarBody(saved: CalendarSettings | null, draft: CalendarDraft): CalendarBody {
  const seconds = calendarPollSeconds(draft.poll, draft.pollUnit)
  const poll = seconds !== null ? { poll_seconds: seconds } : {}
  let source: CalendarBody['source']
  if (draft.sourceType === 'homeassistant') {
    source = { type: 'homeassistant', entity_id: draft.entityId.trim(), ...poll }
  } else {
    const url = secretChange(calendarUrlState(saved), draft.url)
    source = { type: 'ics', ...(typeof url === 'string' && { url: url.trim() }), ...poll }
  }
  return {
    ...(draft.name.trim() !== '' && { name: draft.name.trim() }),
    person: draft.person,
    ...(draft.icon.trim() !== '' && { icon: draft.icon.trim() }),
    ...(draft.colour !== '' && { colour: draft.colour }),
    ...(draft.casing !== '' && { casing: draft.casing }),
    detect_people: draft.detect === 'anywhere' ? 'anywhere' : draft.detect === 'edges',
    detect_in: (['title', 'description'] as const).filter(where => draft.detectIn.includes(where)),
    strip_names: draft.stripNames,
    rules: draft.rules.map(ruleBody),
    source,
  }
}

/** The body of `POST /api/settings/calendars`: the same, with the id. */
export function calendarCreateBody(saved: CalendarSettings | null, draft: CalendarDraft): CalendarCreate {
  return { id: draft.id.trim(), ...calendarBody(saved, draft) }
}

/** What the Code view shows: the body, with the id for a calendar that is not saved yet (it is part of what a new one is made from). */
export function calendarCode(saved: CalendarSettings | null, draft: CalendarDraft): CalendarBody | CalendarCreate {
  return saved ? calendarBody(saved, draft) : calendarCreateBody(saved, draft)
}

/** The form for a body (as typed in the Code view), keeping the id and, unless the body brings one, no new ICS address. */
export function calendarDraftOfBody(body: CalendarBody & { id?: string }, current: CalendarDraft): CalendarDraft {
  const { source } = body
  const seconds = source.poll_seconds ?? CALENDAR_POLL_DEFAULTS[source.type]
  const typedUrl = source.type === 'ics' && typeof source.url === 'string'
  return {
    id: body.id ?? current.id,
    idTouched: current.idTouched || body.id !== undefined,
    name: body.name ?? '',
    icon: body.icon ?? '',
    colour: eventColourDraft(body.colour),
    casing: body.casing ?? '',
    person: body.person,
    sourceType: source.type,
    url: typedUrl ? { mode: 'replace', text: source.url! } : keptSecret(),
    entityId: source.type === 'homeassistant' ? source.entity_id : '',
    ...calendarPollFields(seconds),
    detect: detectOf(body.detect_people ?? true),
    detectIn: [...(body.detect_in ?? ['title', 'description'])],
    stripNames: body.strip_names ?? false,
    rules: (body.rules ?? []).map(rule => newCalendarRuleDraft(rule)),
  }
}

/** Whether the form differs from how it started (`baseline`, made from the saved calendar or the new one). */
export function calendarDirty(saved: CalendarSettings | null, draft: CalendarDraft, baseline: CalendarDraft): boolean {
  return draft.id !== baseline.id || JSON.stringify(calendarBody(saved, draft)) !== JSON.stringify(calendarBody(saved, baseline))
}

// What can be wrong ------------------------------------------------------------------------------

/** Why a regular expression won't compile, in the browser's own words, or null when it does. The pattern is matched case-insensitively, as the server does. */
export function calendarPatternProblem(pattern: string): string | null {
  try {
    new RegExp(pattern, 'i')
    return null
  } catch (error) {
    return error instanceof Error ? error.message.replace(/^Invalid regular expression: \/[\s\S]*\/[a-z]*: /, '') : 'cannot be compiled'
  }
}

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/

export const ruleErrorPath = (index: number, key?: string) => key ? `rules[${index}].${key}` : `rules[${index}]`

/** The problems with a rule's time window, by which end to mark. */
function ruleWindowErrors({ from, to }: Pick<CalendarRuleDraft, 'from' | 'to'>): Partial<Record<'from' | 'to', string>> {
  const errors: Partial<Record<'from' | 'to', string>> = {}
  if (from !== '' && !TIME_PATTERN.test(from)) errors.from = 'must be a time like 22:30'
  if (to !== '' && !TIME_PATTERN.test(to)) errors.to = 'must be a time like 22:30'
  if (from === to) {
    if (from !== '') errors.to = 'must differ from the start (leave both empty to match at any time)'
  } else if (from === '' || to === '') {
    errors[from === '' ? 'from' : 'to'] = 'is needed too: a time window has both a start and an end'
  }
  return errors
}

/** The problems with one rule, by the body's paths: what the server would refuse, in friendlier words. */
function ruleDraftErrors(rule: CalendarRuleDraft, index: number): Record<string, string> {
  const errors: Record<string, string> = {}
  const at = (key: string | undefined, message: string) => { errors[ruleErrorPath(index, key)] = message }
  const match = rule.match.trim()
  if (match !== '') {
    const problem = calendarPatternProblem(rule.match)
    if (problem) at('match', `isn't a valid regular expression: ${problem}`)
  }
  const icon = rule.icon.trim()
  if (icon !== '' && !isSingleEmoji(icon)) at('icon', 'must be a single emoji')
  const windowErrors = ruleWindowErrors(rule)
  for (const key of Object.keys(windowErrors) as ('from' | 'to')[]) at(key, windowErrors[key]!)
  if (rule.people.length === 0 && icon === '' && rule.casing === '') at(undefined, 'needs people, an icon or a casing: that is what a rule gives the events it matches')
  if (match === '' && rule.from === '' && rule.to === '' && rule.days.length === 0) at('when', 'needs something to match on: some text, a time window or days')
  return errors
}

export interface CalendarCheckContext {
  /** Ids of the other calendars. */
  takenIds: readonly string[]
  /** Whether the calendar being saved is new (its id is chosen now). */
  isNew: boolean
  /** The state of the ICS address that is saved for this calendar. */
  urlState: SecretState
  /** The people in the config, to check the default person against; not checked when left out. */
  personIds?: readonly string[]
}

function idProblem(id: string, takenIds: readonly string[]): string | null {
  if (id === '') return 'is needed: lowercase letters, digits and hyphens'
  if (!CALENDAR_ID_PATTERN.test(id)) return 'must be lowercase letters, digits and hyphens, starting with a letter or digit'
  return takenIds.includes(id) ? 'is already used by another calendar' : null
}

function personProblem(person: string, personIds: readonly string[] | undefined): string | null {
  if (person === '') return 'is needed'
  return personIds && !personIds.includes(person) ? `"${person}" is not a person in the config` : null
}

/** What is wrong with where the calendar is read from, by the source's key. */
function sourceErrors(draft: CalendarDraft, urlState: SecretState): Record<string, string> {
  if (draft.sourceType === 'ics') {
    const hasUrl = urlState !== 'not_set' || secretChange(urlState, draft.url) !== undefined
    return hasUrl ? {} : { 'source.url': 'is needed' }
  }
  const isEntity = /^calendar\.\w+$/.test(draft.entityId.trim())
  return isEntity ? {} : { 'source.entity_id': 'must be a calendar entity such as calendar.bin_collection' }
}

function pollProblem(seconds: number | null): string | null {
  if (seconds === null) return 'must be a whole number'
  return seconds < CALENDAR_MIN_POLL_SECONDS ? `must be at least ${CALENDAR_MIN_POLL_SECONDS} seconds` : null
}

/** What is wrong with the form before it is sent, by the body's paths (`name`, `source.url`, `rules[1].match`...). Empty when it can be sent. */
export function calendarDraftErrors(draft: CalendarDraft, context: CalendarCheckContext): Record<string, string> {
  const errors: Record<string, string> = {}
  const note = (path: string, problem: string | null) => { if (problem !== null) errors[path] = problem }
  if (context.isNew) note('id', idProblem(draft.id.trim(), context.takenIds))
  note('person', personProblem(draft.person, context.personIds))
  const icon = draft.icon.trim()
  if (icon !== '' && !isSingleEmoji(icon)) errors.icon = 'must be a single emoji'
  Object.assign(errors, sourceErrors(draft, context.urlState))
  note('source.poll_seconds', pollProblem(calendarPollSeconds(draft.poll, draft.pollUnit)))
  if (draft.detect !== 'off' && draft.detectIn.length === 0) errors.detect_in = 'must include the title, the description or both'
  draft.rules.forEach((rule, index) => Object.assign(errors, ruleDraftErrors(rule, index)))
  return errors
}

/** The first problem filed under `path` or inside it (`source` finds `source.url`; `rules[0].people` finds `rules[0].people[1]`). */
export function calendarFieldError(fields: Readonly<Record<string, string>>, path: string): string | undefined {
  if (fields[path] !== undefined) return fields[path]
  const key = Object.keys(fields).find(other => other.startsWith(`${path}.`) || other.startsWith(`${path}[`))
  return key === undefined ? undefined : fields[key]
}

export interface CalendarRuleErrors {
  match?: string
  from?: string
  to?: string
  days?: string
  people?: string
  icon?: string
  casing?: string
  /** What is wrong with the rule as a whole. */
  general: string[]
}

/** The problems with rule `index`, from a refusal's fields or the form's own checks. */
export function calendarRuleErrors(fields: Readonly<Record<string, string>>, index: number): CalendarRuleErrors {
  const errors: CalendarRuleErrors = { general: [] }
  const named = ['match', 'from', 'to', 'days', 'people', 'icon', 'casing'] as const
  for (const key of named) errors[key] = calendarFieldError(fields, ruleErrorPath(index, key))
  const whole = fields[ruleErrorPath(index)]
  if (whole !== undefined) errors.general.push(whole)
  const when = fields[ruleErrorPath(index, 'when')]
  if (when !== undefined) errors.general.push(when)
  const prefix = `${ruleErrorPath(index)}.`
  for (const [key, message] of Object.entries(fields)) {
    if (key.startsWith(prefix) && key !== `${prefix}when` && !named.some(name => key === `${prefix}${name}` || key.startsWith(`${prefix}${name}[`))) {
      errors.general.push(`${key.slice(prefix.length)} ${message}`)
    }
  }
  return errors
}

/** Whether any problem is filed under rule `index`, to open or mark it. */
export function calendarRuleHasErrors(fields: Readonly<Record<string, string>>, index: number): boolean {
  return calendarFieldError(fields, ruleErrorPath(index)) !== undefined
}

/** Moves a rule up (-1) or down (1). Rules are tried in order and the first with an icon wins, so the order is part of what is saved. */
export function calendarMoveRule(rules: CalendarRuleDraft[], index: number, by: -1 | 1): void {
  const other = index + by
  if (other < 0 || other >= rules.length) return
  ;[rules[index], rules[other]] = [rules[other]!, rules[index]!]
}

/** A rule in a few words, for its heading: its text, time and days. */
export function calendarRuleSummary(rule: CalendarRuleDraft): string {
  const parts: string[] = []
  if (rule.match.trim() !== '') parts.push(`"${rule.match.trim()}"`)
  if (rule.from !== '' && rule.to !== '') parts.push(`${rule.from} to ${rule.to}`)
  if (rule.days.length > 0) parts.push(WEEKDAYS.filter(day => rule.days.includes(day)).map(day => CALENDAR_DAY_LABELS[day]).join(', '))
  return parts.length > 0 ? parts.join(' · ') : 'Not set up yet'
}

/** Whether a rule's time window runs past midnight, and so ends on the next day. */
export function calendarRulePastMidnight(rule: Pick<CalendarRuleDraft, 'from' | 'to'>): boolean {
  return rule.from !== '' && rule.to !== '' && rule.from > rule.to
}

/** What the person and group pickers show: everyone, then each group, with its members' names. */
export interface CalendarAudience {
  id: string
  name: string
  group: boolean
}

export function calendarAudience(people: PeopleStatus): CalendarAudience[] {
  return [
    ...people.people.map(person => ({ id: person.id, name: person.values.name || person.name, group: false })),
    ...people.groups.map(group => ({ id: group.id, name: group.name, group: true })),
  ]
}

// The Code view's schema -------------------------------------------------------------------------

const emojiSchema = z.string().check((ctx) => {
  if (!isSingleEmoji(ctx.value)) ctx.issues.push({ code: 'custom', message: 'must be a single emoji like "🍽️" (quote it)', input: ctx.value, continue: true })
})

const DAY_SETS = {
  every_day: [...WEEKDAYS],
  weekdays: ['mon', 'tue', 'wed', 'thu', 'fri'],
  weekends: ['sat', 'sun'],
} as const

const daysSchema = z.union([
  z.enum(['every_day', 'weekdays', 'weekends']).transform(set => [...DAY_SETS[set]] as CalendarRuleDay[]),
  z.array(z.enum(WEEKDAYS)).transform(list => WEEKDAYS.filter(day => list.includes(day))),
], { error: 'must be every_day, weekdays, weekends, or a list of days such as [mon, wed, fri]' })

const timeSchema = z.string().regex(TIME_PATTERN, 'must be a 24-hour time like "22:30" (quote it)')

const patternSchema = z.string().min(1, 'must not be empty').check((ctx) => {
  const problem = calendarPatternProblem(ctx.value)
  if (problem) ctx.issues.push({ code: 'custom', message: `invalid regular expression: ${problem}`, input: ctx.value, continue: true })
})

const casingSchema = z.enum(CASINGS, { error: CASING_MESSAGE })

const ruleSchema = z.strictObject({
  match: patternSchema.optional(),
  people: z.array(z.string().min(1)).min(1, 'must list at least one person or group id (or leave people out of a rule that only sets an icon or a casing)').optional(),
  icon: emojiSchema.optional(),
  casing: casingSchema.optional(),
  from: timeSchema.optional(),
  to: timeSchema.optional(),
  days: daysSchema.optional(),
}).superRefine((value, ctx) => {
  const issue = (message: string, path: string[] = []) => ctx.addIssue({ code: 'custom', message, path })
  if (value.people === undefined && value.icon === undefined && value.casing === undefined) issue('must set people, an icon, a casing, or a mix of them')
  if (value.from !== undefined && value.to === undefined) issue('is missing: a rule with from needs to as well', ['to'])
  if (value.to !== undefined && value.from === undefined) issue('is missing: a rule with to needs from as well', ['from'])
  if (value.from !== undefined && value.from === value.to) issue('from and to must differ (leave both out to match at any time)', ['to'])
  if (value.match === undefined && value.from === undefined && value.to === undefined && value.days === undefined) {
    issue('must set match, a time (from and to), days, or a mix of them')
  }
})

const pollSchema = z.number().int().min(CALENDAR_MIN_POLL_SECONDS)

const sourceSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ics'), url: z.string().min(1).optional(), poll_seconds: pollSchema.optional() }),
  z.strictObject({ type: z.literal('homeassistant'), entity_id: z.string().regex(/^calendar\.\w+$/, 'must be a calendar entity id like "calendar.bin_collection"'), poll_seconds: pollSchema.optional() }),
], { error: 'type must be "ics" or "homeassistant"' })

/** The Code view's check of a calendar's body: the server's rules for it, so a mistake is found as it is typed. The server checks again. */
export const calendarBodySchema = z.strictObject({
  name: z.string().min(1, 'must not be empty').optional(),
  person: z.string().min(1, 'must not be empty'),
  icon: emojiSchema.optional(),
  colour: z.string().regex(EVENT_COLOUR_PATTERN, EVENT_COLOUR_MESSAGE).optional(),
  casing: casingSchema.optional(),
  detect_people: z.union([z.boolean(), z.literal('anywhere')], { error: 'must be true, false or "anywhere"' }).optional(),
  detect_in: z.array(z.enum(['title', 'description'])).min(1, 'must list "title", "description" or both').optional(),
  strip_names: z.boolean().optional(),
  rules: z.array(ruleSchema).optional(),
  source: sourceSchema,
})

export const calendarCreateSchema = calendarBodySchema.extend({
  id: z.string().regex(CALENDAR_ID_PATTERN, 'must be lowercase letters, digits and hyphens, starting with a letter or digit'),
})
