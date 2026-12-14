import { z } from 'zod'
import { layoutIdSchema, photoFeedIdSchema, scheduleIdSchema, VIEWS } from './display'
import { DAY_MS, dayOf, occurrencesBetweenDays, shiftDay, WEEKDAYS } from './schedule-windows'
import type { Occurrence, Weekday } from './schedule-windows'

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
/** How far ahead `scheduleAt` looks for the next change. An entry recurs at least weekly, so a week and a day cover it. */
export const SCHEDULE_LOOKAHEAD_DAYS = 8

const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a 24-hour time like "22:30"')

/** The days an entry starts on: any of mon to sun, at least one, stored in week order with no repeats. */
export const scheduleDaysSchema = z.array(z.enum(WEEKDAYS, { error: 'must be mon, tue, wed, thu, fri, sat or sun' }))
  .min(1, 'must list at least one day')
  .transform(list => WEEKDAYS.filter(day => list.includes(day)))

export const scheduleStepSchema = z.strictObject({
  view: z.enum(VIEWS, { error: `must be one of ${VIEWS.join(', ')}` }),
  /** The custom layout to show, when `view` is custom. Whether it exists is checked against the library, not here. */
  layout: layoutIdSchema.optional(),
  /** The photo feed to draw from while the step is up. Left out, the layout's or the display's own. */
  photo_feed: photoFeedIdSchema.optional(),
  seconds: z.number().int('must be a whole number of seconds')
    .min(MIN_STEP_SECONDS, `must be at least ${MIN_STEP_SECONDS} seconds`)
    .max(MAX_STEP_SECONDS, `must be at most ${MAX_STEP_SECONDS} seconds (a day)`),
}).superRefine((step, ctx) => {
  if (step.view === 'custom' && step.layout === undefined) ctx.addIssue({ code: 'custom', message: 'is missing: a custom view needs the layout it shows', path: ['layout'] })
  if (step.view !== 'custom' && step.layout !== undefined) ctx.addIssue({ code: 'custom', message: 'is only for the custom view', path: ['layout'] })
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
}).superRefine(refuseOverlaps)

/** The body of a create or an edit: a schedule without its id, which the server gives it (a slug of the name) and keeps. */
export const scheduleInputSchema = z.strictObject({
  name: scheduleNameSchema,
  entries: scheduleEntriesSchema,
}).superRefine(refuseOverlaps)

export type ScheduleStep = z.infer<typeof scheduleStepSchema>
export type ScheduleAction = z.infer<typeof scheduleActionSchema>
export type ScheduleEntry = z.infer<typeof scheduleEntrySchema>
export type Schedule = z.infer<typeof scheduleSchema>
export type ScheduleInput = z.infer<typeof scheduleInputSchema>

/** The part of a schedule the evaluator reads. */
export interface ScheduleShape {
  entries: readonly {
    days: readonly Weekday[]
    from: string
    to: string
    action: { type: 'playlist', steps: readonly { seconds: number }[] } | { type: 'screen_off', wake_on_presence?: boolean }
  }[]
}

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
      let clash: number | null = null
      for (const a of ranges[first]!) {
        for (const b of ranges[second]!) {
          if (a.start < b.end && b.start < a.end) {
            const at = Math.max(a.start, b.start)
            if (clash === null || at < clash) clash = at
          }
        }
      }
      if (clash !== null) found.push({ first, second, day: WEEKDAYS[Math.floor(clash / (24 * 60))]! })
    }
  }
  return found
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
  /** The index of the entry in force, or null in a gap. */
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

/** Every window of every entry that could be open at some point from `from` (minus two days) to `to` (plus one day), by entry. */
function windowsAround(schedule: ScheduleShape, timeZone: string, from: Date, to: Date): { entry: number, window: Occurrence }[] {
  // A window that wraps past midnight started the day before, and the zone's offset can move a day either way.
  const first = shiftDay(dayOf(from, timeZone), -2)
  const last = shiftDay(dayOf(to, timeZone), 1)
  return schedule.entries.flatMap((entry, index) =>
    occurrencesBetweenDays(entry, timeZone, first, last).map(window => ({ entry: index, window })))
}

/**
 * What a schedule shows at `instant`: the entry in force (the first in list
 * order whose window holds the instant, its start included and its end not),
 * the playlist step the clock gives, and when that next changes.
 */
export function scheduleAt(schedule: ScheduleShape, timeZone: string, instant: Date, run: ScheduleRun = {}): ScheduleAt {
  const now = instant.getTime()
  const horizon = new Date(now + SCHEDULE_LOOKAHEAD_DAYS * DAY_MS)
  const windows = windowsAround(schedule, timeZone, instant, horizon)

  let current: { entry: number, window: Occurrence } | null = null
  for (const candidate of windows) {
    const { start, end } = candidate.window
    if (start.getTime() <= now && now < end.getTime() && (current === null || candidate.entry < current.entry)) current = candidate
  }

  // The next change: any entry boundary still ahead, a pause ending, and below, the next step.
  let next: number | null = null
  const consider = (at: number) => {
    if (at > now && at <= horizon.getTime() && (next === null || at < next)) next = at
  }
  for (const { window } of windows) {
    consider(window.start.getTime())
    consider(window.end.getTime())
  }
  const pausedUntil = run.paused_until?.getTime() ?? null
  if (pausedUntil !== null) consider(pausedUntil)

  const answer: ScheduleAt = {
    entry: null,
    kind: null,
    window: null,
    step: null,
    step_started_at: null,
    paused: pausedUntil !== null && now < pausedUntil,
    next_change_at: null,
  }

  if (current) {
    const action = schedule.entries[current.entry]!.action
    answer.entry = current.entry
    answer.window = current.window
    answer.kind = action.type
    if (action.type === 'playlist' && action.steps.length > 0) {
      const anchor = run.anchor && run.anchor.window_start.getTime() === current.window.start.getTime() && run.anchor.at.getTime() <= now ? run.anchor.at.getTime() : null
      const from = anchor ?? current.window.start.getTime()
      const cycle = action.steps.reduce((total, step) => total + step.seconds * 1000, 0)
      let into = (now - from) % cycle
      let index = 0
      while (into >= action.steps[index]!.seconds * 1000) {
        into -= action.steps[index]!.seconds * 1000
        index++
      }
      answer.step = index
      if (action.steps.length > 1) {
        const startedAt = now - into
        answer.step_started_at = new Date(startedAt)
        consider(startedAt + action.steps[index]!.seconds * 1000)
      } else {
        // A playlist of one step never changes step: it has been up since the cycle began.
        answer.step_started_at = new Date(from)
      }
    }
  }

  answer.next_change_at = next === null ? null : new Date(next)
  return answer
}

/**
 * The anchor that puts the playlist in force at `instant` on its next step now
 * (round to the first after the last), for "next step". Null when no playlist
 * of two or more steps is in force.
 */
export function nextStepAnchor(schedule: ScheduleShape, timeZone: string, instant: Date, run: ScheduleRun = {}): ScheduleAnchor | null {
  const answer = scheduleAt(schedule, timeZone, instant, run)
  if (answer.entry === null || answer.step === null || answer.window === null) return null
  const action = schedule.entries[answer.entry]!.action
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
export function screenTimetable(schedule: ScheduleShape, timeZone: string, from: Date, days: number): ScreenOffWindow[] {
  const until = new Date(from.getTime() + days * DAY_MS)
  const windows = windowsAround(schedule, timeZone, from, until)
    .flatMap(({ entry, window }) => {
      const action = schedule.entries[entry]!.action
      if (action.type !== 'screen_off') return []
      if (window.end.getTime() <= from.getTime() || window.start.getTime() >= until.getTime()) return []
      return [{ start: window.start, end: window.end, wake_on_presence: action.wake_on_presence ?? false }]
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
