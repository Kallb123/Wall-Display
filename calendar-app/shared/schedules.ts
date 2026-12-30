import { z } from 'zod'
import { layoutIdSchema, photoFeedIdSchema, scheduleIdSchema, VIEWS } from './display'
import type { View } from './display'
import { DAY_MS, dayOf, minutesOf, occurrenceOn, shiftDay, WEEKDAYS } from './schedule-windows'
import type { Day, Occurrence, Weekday } from './schedule-windows'
import { zonedWallTimeToUtc } from './zoned-time'

// Schedules as playlists (docs/schedules-plan.md, PR P.1). A schedule is a
// week of entries; an entry is a time window that runs a playlist of views,
// each step for its own number of seconds, or turns the screen off. This file
// is the model and the evaluator, and nothing else: no I/O, no clock of its
// own, so the server, the display page and the tests all get the same answer.
//
// The evaluator works the step out from the clock. The cycle is counted from
// the moment the entry's window opened (or from an anchor set by "next step"),
// so two callers with the same schedule, time zone and instant always agree,
// without keeping anything in step between them. Durations are real elapsed
// time, so a window that spans a clock change still gives every step its full
// length.

/** The shortest and longest a playlist step may last, in seconds. */
export const MIN_STEP_SECONDS = 30
export const MAX_STEP_SECONDS = 24 * 60 * 60
/** The most steps in one playlist, and the most entries in one schedule. */
export const MAX_STEPS = 20
export const MAX_ENTRIES = 50
export const MAX_SCHEDULE_NAME = 60
/** The most overrides on one schedule, and the most entries in one override (docs/schedules-plan.md §2.1, PR P.9). */
export const MAX_OVERRIDES = 50
export const MAX_OVERRIDE_ENTRIES = 20
/** How far ahead the server resolves a special-day override's dates (`resolveOverrideDays`). */
export const OVERRIDE_DAYS_AHEAD = 400
/** How far ahead `scheduleAt` looks for the next change. An entry recurs at least weekly, so a week and a day cover it. */
export const SCHEDULE_LOOKAHEAD_DAYS = 8

const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a 24-hour time like "22:30"')

/** The days an entry starts on: any of mon to sun, at least one, stored in week order with no repeats. */
export const scheduleDaysSchema = z.array(z.enum(WEEKDAYS, { error: 'must be mon, tue, wed, thu, fri, sat or sun' }))
  .min(1, 'must list at least one day')
  .transform(list => WEEKDAYS.filter(day => list.includes(day)))

/**
 * What a step can show: a view, or `scene`, a special day scene's takeover
 * (PR P.10), drawn as Preview on wall draws it, without the badge.
 */
export const STEP_VIEWS = [...VIEWS, 'scene'] as const
export type StepView = (typeof STEP_VIEWS)[number]

/** The view a scene step puts up, for the scene's takeover to show on: a takeover only shows on a calendar view, and the month is the one a special day's art is made for. */
export const SCENE_STEP_VIEW = 'month' satisfies View

export const scheduleStepSchema = z.strictObject({
  view: z.enum(STEP_VIEWS, { error: `must be one of ${STEP_VIEWS.join(', ')}` }),
  /** The custom layout to show, when `view` is custom. Whether it exists is checked against the library, not here. */
  layout: layoutIdSchema.optional(),
  /** The special day scene to show, when `view` is scene (PR P.10). Whether it exists is checked against the scenes, not here. */
  scene: z.string().min(1, 'must not be empty').max(80, 'must be at most 80 characters').optional(),
  /** The photo feed to draw from while the step is up. Left out, the layout's or the display's own. */
  photo_feed: photoFeedIdSchema.optional(),
  seconds: z.number().int('must be a whole number of seconds')
    .min(MIN_STEP_SECONDS, `must be at least ${MIN_STEP_SECONDS} seconds`)
    .max(MAX_STEP_SECONDS, `must be at most ${MAX_STEP_SECONDS} seconds (a day)`),
}).superRefine((step, ctx) => {
  if (step.view === 'custom' && step.layout === undefined) ctx.addIssue({ code: 'custom', message: 'is missing: a custom view needs the layout it shows', path: ['layout'] })
  if (step.view !== 'custom' && step.layout !== undefined) ctx.addIssue({ code: 'custom', message: 'is only for the custom view', path: ['layout'] })
  if (step.view === 'scene' && step.scene === undefined) ctx.addIssue({ code: 'custom', message: 'is missing: a scene step needs the scene it shows', path: ['scene'] })
  if (step.view !== 'scene' && step.scene !== undefined) ctx.addIssue({ code: 'custom', message: 'is only for a scene step', path: ['scene'] })
  if (step.view === 'scene' && step.photo_feed !== undefined) ctx.addIssue({ code: 'custom', message: 'is not for a scene step, which shows no photos', path: ['photo_feed'] })
})

export const scheduleActionSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('playlist'),
    steps: z.array(scheduleStepSchema).min(1, 'must have at least one step').max(MAX_STEPS, `must have at most ${MAX_STEPS} steps`),
  }),
  z.strictObject({
    type: z.literal('screen_off'),
    /** Whether presence may turn the screen on during the window. */
    wake_on_presence: z.boolean().default(false),
  }),
], { error: 'type must be "playlist" or "screen_off"' })

export const scheduleEntrySchema = z.strictObject({
  days: scheduleDaysSchema,
  from: timeSchema,
  /** Earlier than `from` runs past midnight, ending the next day. */
  to: timeSchema,
  action: scheduleActionSchema,
}).refine(entry => entry.from !== entry.to, {
  message: 'from and to must differ',
  path: ['to'],
})

// ---------------------------------------------------------------------------
// Date overrides (PR P.9)

const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date like "2026-12-25"').refine(isRealDate, 'is not a real date')

function isRealDate(text: string): boolean {
  const [year, month, day] = text.split('-').map(Number)
  const date = new Date(Date.UTC(year!, month! - 1, day!))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month! - 1 && date.getUTCDate() === day
}

/** The days an override covers: one date, a range (both ends included), a date every year (29 February falls on the 28th in other years), or the days of a special day, or of every special day that uses a scene. */
export const overrideDatesSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('date'), date: isoDateSchema }),
  z.strictObject({ type: z.literal('range'), from: isoDateSchema, to: isoDateSchema })
    .refine(range => range.from <= range.to, { message: 'must not end before it starts', path: ['to'] }),
  z.strictObject({
    type: z.literal('yearly'),
    month: z.number().int().min(1, 'must be 1 to 12').max(12, 'must be 1 to 12'),
    day: z.number().int().min(1, 'must be 1 to 31').max(31, 'must be 1 to 31'),
  }).refine(date => date.day <= [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][date.month - 1]!, { message: 'is not a day of that month', path: ['day'] }),
  z.strictObject({ type: z.literal('special_day'), special_day: z.string().min(1).optional(), scene: z.string().min(1).optional() })
    .refine(dates => (dates.special_day === undefined) !== (dates.scene === undefined), { message: 'must name exactly one of special_day and scene' }),
], { error: 'type must be "date", "range", "yearly" or "special_day"' })

/**
 * An override's entry: a window like the week's, on every day the override
 * covers. A window starts on the day it is in force for and may run past
 * midnight; `from` equal to `to` is the whole day (24 hours, "All day").
 */
export const overrideEntrySchema = z.strictObject({
  from: timeSchema,
  to: timeSchema,
  action: scheduleActionSchema,
})

export const OVERRIDE_MODES = ['replace_day', 'on_top'] as const
export const OVERRIDE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/

export const overrideSchema = z.strictObject({
  id: z.string().regex(OVERRIDE_ID_PATTERN, 'must be 1 to 40 lowercase letters, digits and hyphens, starting with a letter or digit'),
  name: z.string().trim().min(1, 'must not be empty').max(MAX_SCHEDULE_NAME, `must be at most ${MAX_SCHEDULE_NAME} characters`),
  dates: overrideDatesSchema,
  /** `replace_day`: the week's entries that start on a covered day are ignored. `on_top`: the override's entries win where they cover the time, and the week carries on around them. */
  mode: z.enum(OVERRIDE_MODES, { error: 'must be replace_day or on_top' }),
  entries: z.array(overrideEntrySchema).min(1, 'must have at least one entry').max(MAX_OVERRIDE_ENTRIES, `must have at most ${MAX_OVERRIDE_ENTRIES} entries`),
}).superRefine((override, ctx) => {
  for (const clash of overrideEntryOverlaps(override.entries)) {
    ctx.addIssue({ code: 'custom', message: `overlaps entry ${clash.first + 1} (an override's entries may not overlap)`, path: ['entries', clash.second] })
  }
})

export type OverrideDates = z.infer<typeof overrideDatesSchema>
export type OverrideEntry = z.infer<typeof overrideEntrySchema>
export type Override = z.infer<typeof overrideSchema>
export type OverrideMode = (typeof OVERRIDE_MODES)[number]

/** The overrides of one schedule, in priority order, first wins. Ids are unique within it. */
const overridesSchema = z.array(overrideSchema).max(MAX_OVERRIDES, `must have at most ${MAX_OVERRIDES} overrides`).default([])

/** Reports a repeated override id on the later one. */
function refuseRepeatedOverrideIds(schedule: { overrides: readonly { id: string }[] }, ctx: z.core.$RefinementCtx): void {
  const seen = new Set<string>()
  for (const [index, override] of schedule.overrides.entries()) {
    if (seen.has(override.id)) ctx.addIssue({ code: 'custom', message: `repeats the id "${override.id}"`, path: ['overrides', index, 'id'] })
    seen.add(override.id)
  }
}

const scheduleNameSchema = z.string().trim().min(1, 'must not be empty').max(MAX_SCHEDULE_NAME, `must be at most ${MAX_SCHEDULE_NAME} characters`)
const scheduleEntriesSchema = z.array(scheduleEntrySchema).max(MAX_ENTRIES, `must have at most ${MAX_ENTRIES} entries`)

/** Reports every overlap as an issue on the later entry, so a form can mark it. */
function refuseOverlaps(schedule: { entries: ScheduleShape['entries'] }, ctx: z.core.$RefinementCtx): void {
  for (const clash of entryOverlaps(schedule.entries)) {
    ctx.addIssue({
      code: 'custom',
      message: `overlaps entry ${clash.first + 1} on ${clash.day} (entries on the same day may not overlap)`,
      path: ['entries', clash.second],
    })
  }
}

export const scheduleSchema = z.strictObject({
  id: scheduleIdSchema,
  name: scheduleNameSchema,
  entries: scheduleEntriesSchema,
  /** A schedule from before PR P.9 has none. */
  overrides: overridesSchema,
}).superRefine((schedule, ctx) => {
  refuseOverlaps(schedule, ctx)
  refuseRepeatedOverrideIds(schedule, ctx)
})

/** The body of a create or an edit: a schedule without its id, which the server gives it (a slug of the name) and keeps. */
export const scheduleInputSchema = z.strictObject({
  name: scheduleNameSchema,
  entries: scheduleEntriesSchema,
  overrides: overridesSchema,
}).superRefine((schedule, ctx) => {
  refuseOverlaps(schedule, ctx)
  refuseRepeatedOverrideIds(schedule, ctx)
})

export type ScheduleStep = z.infer<typeof scheduleStepSchema>
export type ScheduleAction = z.infer<typeof scheduleActionSchema>
export type ScheduleEntry = z.infer<typeof scheduleEntrySchema>
export type Schedule = z.infer<typeof scheduleSchema>
export type ScheduleInput = z.infer<typeof scheduleInputSchema>

type ShapeAction = { type: 'playlist', steps: readonly { seconds: number }[] } | { type: 'screen_off', wake_on_presence?: boolean }

/** The part of a schedule the evaluator reads. */
export interface ScheduleShape {
  entries: readonly {
    days: readonly Weekday[]
    from: string
    to: string
    action: ShapeAction
  }[]
  /** Left out, none. */
  overrides?: readonly {
    id: string
    dates: OverrideDates
    mode: OverrideMode
    entries: readonly { from: string, to: string, action: ShapeAction }[]
  }[]
}

/**
 * The dates (`YYYY-MM-DD`) each special-day override covers, by override id,
 * as the server resolves them (`resolveOverrideDays`): the evaluator never
 * works out special days itself. The other kinds of dates need nothing here.
 */
export type OverrideDays = Readonly<Record<string, readonly string[]>>

// ---------------------------------------------------------------------------
// Overlaps

export interface EntryOverlap {
  /** The earlier entry's index. */
  first: number
  /** The later entry's index, the one a form marks. */
  second: number
  /** The weekday the clash starts on, on the wall clock. */
  day: Weekday
}

const WEEK_MINUTES = 7 * 24 * 60

function clockMinutes(time: string): number {
  const [hour, minute] = time.split(':').map(Number)
  return hour! * 60 + minute!
}

/** An entry's windows as half-open minute ranges of a week from Monday 00:00, split where one wraps from Sunday into Monday. */
function weekRanges(entry: ScheduleShape['entries'][number]): { start: number, end: number, day: Weekday }[] {
  const from = clockMinutes(entry.from)
  const to = clockMinutes(entry.to)
  const length = to > from ? to - from : to + 24 * 60 - from
  const ranges: { start: number, end: number, day: Weekday }[] = []
  for (const day of entry.days) {
    const start = WEEKDAYS.indexOf(day) * 24 * 60 + from
    const end = start + length
    if (end <= WEEK_MINUTES) {
      ranges.push({ start, end, day })
    } else {
      ranges.push({ start, end: WEEK_MINUTES, day })
      ranges.push({ start: 0, end: end - WEEK_MINUTES, day: 'mon' })
    }
  }
  return ranges
}

/** The first minute of the week two entries' ranges share, or null when they never do. */
function firstClash(a: readonly { start: number, end: number }[], b: readonly { start: number, end: number }[]): number | null {
  const clashes = a.flatMap(one => b
    .filter(other => one.start < other.end && other.start < one.end)
    .map(other => Math.max(one.start, other.start)))
  return clashes.length > 0 ? Math.min(...clashes) : null
}

/**
 * Every pair of entries whose windows overlap on the wall clock, once per pair
 * (at the first clash in the week, from Monday). Back-to-back windows (one
 * ending at 09:00, the next starting at 09:00) do not overlap. Read on the wall
 * clock, so a clock change never makes or hides a clash.
 */
export function entryOverlaps(entries: ScheduleShape['entries']): EntryOverlap[] {
  const ranges = entries.map(weekRanges)
  const found: EntryOverlap[] = []
  for (let second = 1; second < entries.length; second++) {
    for (let first = 0; first < second; first++) {
      const clash = firstClash(ranges[first]!, ranges[second]!)
      if (clash !== null) found.push({ first, second, day: WEEKDAYS[Math.floor(clash / (24 * 60))]! })
    }
  }
  return found
}

/** The pairs of an override's entries that overlap on a day it covers, or where one past midnight runs into the next covered day's. */
export function overrideEntryOverlaps(entries: readonly { from: string, to: string }[]): { first: number, second: number }[] {
  const ranges = entries.map((entry) => {
    const from = clockMinutes(entry.from)
    const to = clockMinutes(entry.to)
    const length = to > from ? to - from : to + 24 * 60 - from
    return { start: from, end: from + length }
  })
  const found: { first: number, second: number }[] = []
  for (let second = 1; second < ranges.length; second++) {
    for (let first = 0; first < second; first++) {
      const a = ranges[first]!
      const b = ranges[second]!
      // On consecutive days covered, a window past midnight runs into the next day's windows: compare a day either way too.
      const clash = [0, 24 * 60, -24 * 60].some(shift => a.start < b.end + shift && b.start + shift < a.end)
      if (clash) found.push({ first, second })
    }
  }
  return found
}

function isoDay(day: Day): string {
  return `${day.year}-${String(day.month).padStart(2, '0')}-${String(day.day).padStart(2, '0')}`
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

/** Whether an override covers the local day `date` (`YYYY-MM-DD`). A special-day override looks its dates up in `days`. */
export function overrideCovers(dates: OverrideDates, date: string, days: readonly string[] | undefined): boolean {
  switch (dates.type) {
    case 'date': return dates.date === date
    case 'range': return dates.from <= date && date <= dates.to
    case 'yearly': {
      const [year, month, day] = date.split('-').map(Number)
      if (month !== dates.month) return false
      // 29 February falls on the 28th in a year without one.
      if (dates.month === 2 && dates.day === 29 && !isLeapYear(year!)) return day === 28
      return day === dates.day
    }
    case 'special_day': return days?.includes(date) ?? false
  }
}

/** The occurrence an override's entry opens on `day`. `from` equal to `to` is the whole day; a `to` before `from` ends the next day. */
function overrideOccurrence(entry: { from: string, to: string }, timeZone: string, day: Day): Occurrence | null {
  const from = minutesOf(entry.from)
  const to = minutesOf(entry.to)
  const wraps = from.hour * 60 + from.minute >= to.hour * 60 + to.minute
  const start = zonedWallTimeToUtc({ ...day, hour: from.hour, minute: from.minute }, timeZone)
  const end = zonedWallTimeToUtc({ ...(wraps ? shiftDay(day, 1) : day), hour: to.hour, minute: to.minute }, timeZone)
  return end.getTime() > start.getTime() ? { start, end } : null
}

// ---------------------------------------------------------------------------
// The evaluator

/** Where "next step" restarted a window's cycle from. */
export interface ScheduleAnchor {
  window_start: Date
  at: Date
}

/** What a display has done to its schedule: skipped on (`anchor`) or paused. */
export interface ScheduleRun {
  /**
   * The instant the playlist's cycle is counted from instead of the window's
   * start, set by "next step" so the step it moved to starts then (it may be
   * before the window opened, when the step skipped to is far into the cycle).
   * It belongs to the window that opened at `window_start`, and is ignored in
   * any other window, or when `at` is after the instant.
   */
  anchor?: ScheduleAnchor | null
  /**
   * The schedule changes nothing until this instant. The caller sets it to
   * whichever ends first, its pause or the next entry boundary; the evaluator
   * only compares it with the time.
   */
  paused_until?: Date | null
}

export interface ScheduleAt {
  /** The index of the override whose entry is in force, or null for the week's own entry (or a gap). */
  override: number | null
  /** The index of the entry in force, in the override's entries or the week's, or null in a gap. */
  entry: number | null
  kind: 'playlist' | 'screen_off' | null
  /** The window of the entry in force, or null in a gap. */
  window: Occurrence | null
  /** The index of the playlist step on show, or null for a gap or screen off. */
  step: number | null
  step_started_at: Date | null
  /** True while `paused_until` is still ahead. The entry and step are worked out all the same. */
  paused: boolean
  /** The next instant the answer changes (a step, an entry starting or ending, a pause ending), or null for none within the look-ahead. */
  next_change_at: Date | null
}

/** One window of an entry, with whose entry it is and its rank: lower wins (overrides in list order, then the week's entries in list order). */
interface RankedWindow {
  override: number | null
  entry: number
  rank: number
  action: ShapeAction
  window: Occurrence
}

/**
 * The windows that open on one local day, with the day rules of the overrides
 * (§2.2): the week's entries that start that day unless a `replace_day`
 * override covers it (the first in the list that does decides), plus that
 * override's entries and those of every `on_top` override that covers it.
 */
function windowsOn(schedule: ScheduleShape, timeZone: string, day: Day, overrideDays: OverrideDays): RankedWindow[] {
  const overrides = schedule.overrides ?? []
  const date = isoDay(day)
  const covering = overrides.flatMap((override, index) => overrideCovers(override.dates, date, overrideDays[override.id]) ? [index] : [])
  const replacing = covering.find(index => overrides[index]!.mode === 'replace_day')
  const found: RankedWindow[] = []
  const add = (window: Occurrence | null, owner: Omit<RankedWindow, 'window'>) => {
    if (window) found.push({ ...owner, window })
  }
  if (replacing === undefined) {
    schedule.entries.forEach((entry, index) => add(occurrenceOn(entry, timeZone, day), { override: null, entry: index, rank: overrides.length + index, action: entry.action }))
  }
  for (const index of covering) {
    const override = overrides[index]!
    if (override.mode === 'replace_day' && index !== replacing) continue
    override.entries.forEach((entry, position) => add(overrideOccurrence(entry, timeZone, day), { override: index, entry: position, rank: index, action: entry.action }))
  }
  return found
}

/**
 * Every window that could be open at some point from `from` (minus two days)
 * to `to` (plus one day), day by day (`windowsOn`). An entry belongs to the day
 * it starts on, so a week's window that runs past midnight into an override day
 * still runs to its end.
 */
function windowsAround(schedule: ScheduleShape, timeZone: string, from: Date, to: Date, overrideDays: OverrideDays): RankedWindow[] {
  // A window that wraps past midnight started the day before, and the zone's offset can move a day either way.
  const first = shiftDay(dayOf(from, timeZone), -2)
  const last = shiftDay(dayOf(to, timeZone), 1)
  const count = Math.round((Date.UTC(last.year, last.month - 1, last.day) - Date.UTC(first.year, first.month - 1, first.day)) / DAY_MS)
  const found: RankedWindow[] = []
  for (let offset = 0; offset <= count; offset++) found.push(...windowsOn(schedule, timeZone, shiftDay(first, offset), overrideDays))
  return found
}

/** The step of a playlist on show at `now` in `window`, when it went up, and when the next one does (null when there is only one). Its cycle is counted from the run's anchor, if that is for this window. */
function stepOnShow(steps: readonly { seconds: number }[], window: Occurrence, now: number, anchor: ScheduleAnchor | null | undefined): { step: number, startedAt: number, endsAt: number | null } {
  const isAnchored = anchor && anchor.window_start.getTime() === window.start.getTime() && anchor.at.getTime() <= now
  const from = (isAnchored ? anchor.at : window.start).getTime()
  // A playlist of one step never changes step: it has been up since the cycle began.
  if (steps.length === 1) return { step: 0, startedAt: from, endsAt: null }

  const lengths = steps.map(step => step.seconds * 1000)
  const cycle = lengths.reduce((total, length) => total + length, 0)
  let into = (now - from) % cycle
  let step = 0
  while (into >= lengths[step]!) {
    into -= lengths[step]!
    step++
  }
  return { step, startedAt: now - into, endsAt: now - into + lengths[step]! }
}

/** The window open at `now` that comes first by rank, or null in a gap. */
function windowInForce(windows: readonly RankedWindow[], now: number): RankedWindow | null {
  return windows
    .filter(({ window }) => window.start.getTime() <= now && now < window.end.getTime())
    .reduce<RankedWindow | null>((best, candidate) => best === null || candidate.rank < best.rank ? candidate : best, null)
}

/**
 * What a schedule shows at `instant`: the entry in force (the first in list
 * order whose window holds the instant, its start included and its end not),
 * the playlist step the clock gives, and when that next changes.
 */
export function scheduleAt(schedule: ScheduleShape, timeZone: string, instant: Date, run: ScheduleRun = {}, overrideDays: OverrideDays = {}): ScheduleAt {
  const now = instant.getTime()
  const horizon = new Date(now + SCHEDULE_LOOKAHEAD_DAYS * DAY_MS)
  const windows = windowsAround(schedule, timeZone, instant, horizon, overrideDays)
  const current = windowInForce(windows, now)
  const steps = current?.action.type === 'playlist' ? current.action.steps : []
  const shown = current && steps.length > 0 ? stepOnShow(steps, current.window, now, run.anchor) : null
  const pausedUntil = run.paused_until?.getTime() ?? null

  // What can change the answer: an entry boundary, a pause ending and the next step. The first still ahead does.
  const next = [...windows.flatMap(({ window }) => [window.start.getTime(), window.end.getTime()]), pausedUntil, shown?.endsAt ?? null]
    .filter(at => at !== null)
    .filter(at => at > now && at <= horizon.getTime())
    .reduce((first, at) => Math.min(first, at), Infinity)

  return {
    override: current?.override ?? null,
    entry: current?.entry ?? null,
    kind: current?.action.type ?? null,
    window: current?.window ?? null,
    step: shown?.step ?? null,
    step_started_at: shown && new Date(shown.startedAt),
    paused: pausedUntil !== null && now < pausedUntil,
    next_change_at: next === Infinity ? null : new Date(next),
  }
}

/**
 * The anchor that puts the playlist in force at `instant` on its next step now
 * (round to the first after the last), for "next step". Null when no playlist
 * of two or more steps is in force.
 */
export function nextStepAnchor(schedule: ScheduleShape, timeZone: string, instant: Date, run: ScheduleRun = {}, overrideDays: OverrideDays = {}): ScheduleAnchor | null {
  const answer = scheduleAt(schedule, timeZone, instant, run, overrideDays)
  if (answer.entry === null || answer.step === null || answer.window === null) return null
  const action = entryAt(schedule, answer)!.action
  if (action.type !== 'playlist' || action.steps.length < 2) return null
  const next = (answer.step + 1) % action.steps.length
  const offset = action.steps.slice(0, next).reduce((total, step) => total + step.seconds * 1000, 0)
  return { window_start: answer.window.start, at: new Date(instant.getTime() - offset) }
}

// ---------------------------------------------------------------------------
// The screen timetable

export interface ScreenOffWindow {
  start: Date
  end: Date
  wake_on_presence: boolean
}

/**
 * The schedule's screen-off windows that are open at some point in the `days`
 * days from `from`, in order, as UTC instants, for the Pi agent (which then
 * needs no time zone rules). A window already open at `from` is included with
 * its real start. Windows that touch or overlap, with the same
 * `wake_on_presence`, are joined, so the screen isn't woken for an instant
 * between them.
 */
export function screenTimetable(schedule: ScheduleShape, timeZone: string, from: Date, days: number, overrideDays: OverrideDays = {}): ScreenOffWindow[] {
  const until = new Date(from.getTime() + days * DAY_MS)
  const all = windowsAround(schedule, timeZone, from, until, overrideDays)
  // Where a higher-ranked window covers part of a screen-off one, the screen is not off there: only the parts where
  // the screen-off window is the one in force count.
  const windows = all
    .flatMap(({ action, window, rank }) => {
      if (action.type !== 'screen_off') return []
      if (window.end.getTime() <= from.getTime() || window.start.getTime() >= until.getTime()) return []
      return uncovered(window, all.filter(other => other.rank < rank).map(other => other.window))
        .map(part => ({ start: part.start, end: part.end, wake_on_presence: action.wake_on_presence ?? false }))
    })
    .sort((a, b) => a.start.getTime() - b.start.getTime() || a.end.getTime() - b.end.getTime())

  const joined: ScreenOffWindow[] = []
  for (const window of windows) {
    const last = joined.at(-1)
    if (last && last.wake_on_presence === window.wake_on_presence && window.start.getTime() <= last.end.getTime()) {
      if (window.end.getTime() > last.end.getTime()) last.end = window.end
    } else {
      joined.push({ ...window })
    }
  }
  return joined
}

/** The parts of `window` that none of `above` covers. */
function uncovered(window: Occurrence, above: readonly Occurrence[]): Occurrence[] {
  let parts: Occurrence[] = [window]
  for (const cover of above) {
    parts = parts.flatMap((part) => {
      if (cover.end.getTime() <= part.start.getTime() || cover.start.getTime() >= part.end.getTime()) return [part]
      const pieces: Occurrence[] = []
      if (cover.start.getTime() > part.start.getTime()) pieces.push({ start: part.start, end: cover.start })
      if (cover.end.getTime() < part.end.getTime()) pieces.push({ start: cover.end, end: part.end })
      return pieces
    })
  }
  return parts
}

/** The entry an answer of `scheduleAt` names: the override's or the week's, or null in a gap. */
export function entryAt<S extends ScheduleShape>(schedule: S, at: { override: number | null, entry: number | null }): (S['entries'][number] | NonNullable<S['overrides']>[number]['entries'][number]) | null {
  if (at.entry === null) return null
  if (at.override === null) return schedule.entries[at.entry] ?? null
  return schedule.overrides?.[at.override]?.entries[at.entry] ?? null
}

/** The special days an override can follow, as `resolveOverrideDays` reads them: each day's dates come from `dates`. */
export interface OverrideSpecialDay {
  id: string
  scene_id: string | null
}

/**
 * The dates each special-day override of `schedule` covers from `from` to
 * `to` (`YYYY-MM-DD`, both included), by override id, for the evaluator. The
 * server works it out, because only it knows the special days: `datesOf` gives
 * a special day's dates in the range. Other overrides are left out.
 */
export function resolveOverrideDays<D extends OverrideSpecialDay>(schedule: Pick<ScheduleShape, 'overrides'>, specialDays: readonly D[], datesOf: (day: D) => readonly string[]): Record<string, string[]> {
  const resolved: Record<string, string[]> = {}
  for (const override of schedule.overrides ?? []) {
    if (override.dates.type !== 'special_day') continue
    const { special_day: dayId, scene } = override.dates
    const following = specialDays.filter(day => dayId !== undefined ? day.id === dayId : day.scene_id === scene)
    resolved[override.id] = [...new Set(following.flatMap(datesOf))].sort()
  }
  return resolved
}
