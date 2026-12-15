import type { View } from '../../shared/display'
import { PHOTO_VIEWS } from '../../shared/display'
import { addDays, todayIn } from '../../shared/dates'
import type { CustomLayout } from '../../shared/layouts'
import { MAX_OVERRIDE_ENTRIES, MAX_OVERRIDES, MAX_SCHEDULE_NAME, MAX_STEP_SECONDS, MAX_STEPS, MIN_STEP_SECONDS, OVERRIDE_DAYS_AHEAD, overrideCovers, overrideEntryOverlaps, resolveOverrideDays } from '../../shared/schedules'
import type { Override, OverrideDates, OverrideDays, OverrideEntry, OverrideMode, ScheduleAction } from '../../shared/schedules'
import { specialDayDatesBetween } from '../../shared/special-days'
import type { SpecialDay, SpecialDayScene } from '../../shared/special-days'
import { WEEKDAYS } from '../../shared/schedule-windows'
import type { ScheduleEditorContext, ScheduleEditorError } from './scheduleEditor'
import { SCHEDULE_DAY_LABELS, newScheduleStep, scheduleActionLabel } from './scheduleEditor'

// The Schedules tab's date overrides (docs/schedules-plan.md §1, PR P.9), as
// pure functions: a new override, the words for its days and its entries, the
// checks, the special-day dates the editor works out for itself (the server
// does the same for the wall), the next few days that an override changes,
// and which overrides a higher one hides completely. Names start with
// `override` or `scheduleOverride` because Nuxt auto-imports every export of
// app/utils into one namespace.

/** The special days and scenes an override can follow, as the editor knows them. */
export interface OverrideFollowables {
  specialDays: readonly Pick<SpecialDay, 'id' | 'name' | 'scene_id'>[]
  scenes: readonly Pick<SpecialDayScene, 'id' | 'name'>[]
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const
export const OVERRIDE_MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const

/** The kinds of days, in the order the editor offers them. */
export const OVERRIDE_DATE_KINDS: readonly { type: OverrideDates['type'], label: string }[] = [
  { type: 'yearly', label: 'Every year' },
  { type: 'date', label: 'One date' },
  { type: 'range', label: 'From one date to another' },
  { type: 'special_day', label: 'The days of a special day' },
]

export const OVERRIDE_MODE_LABELS: Record<OverrideMode, string> = { replace_day: 'Replace the day', on_top: 'On top' }

/** An id no override in `overrides` has: `override-1`, `override-2`, … It never changes once given, so a rename keeps the wall's dates. */
export function newOverrideId(overrides: readonly Pick<Override, 'id'>[]): string {
  const taken = new Set(overrides.map(override => override.id))
  let n = overrides.length + 1
  while (taken.has(`override-${n}`)) n++
  return `override-${n}`
}

/** The entry an override starts with, or that "Add an entry" adds: all day, the month for 5 minutes. */
export function newOverrideEntry(): OverrideEntry {
  return { from: '00:00', to: '00:00', action: { type: 'playlist', steps: [newScheduleStep()] } }
}

/** The override "Add an override" adds: no name yet, today's date every year, replacing the day all day. */
export function newOverride(overrides: readonly Pick<Override, 'id'>[], today: string): Override {
  const [, month, day] = today.split('-').map(Number)
  return { id: newOverrideId(overrides), name: '', dates: { type: 'yearly', month: month!, day: day! }, mode: 'replace_day', entries: [newOverrideEntry()] }
}

/** The days changed to another kind, starting from `today` (and its special days) where the old kind has nothing to carry over. */
export function overrideDatesOfKind(dates: OverrideDates, type: OverrideDates['type'], today: string, followables: OverrideFollowables): OverrideDates {
  if (dates.type === type) return dates
  const first = dates.type === 'date' ? dates.date : dates.type === 'range' ? dates.from : null
  const start = first ?? today
  const [, month, day] = start.split('-').map(Number)
  switch (type) {
    case 'date': return { type, date: start }
    case 'range': return { type, from: start, to: dates.type === 'range' ? dates.to : start }
    case 'yearly': return dates.type === 'yearly' ? dates : { type, month: month!, day: day! }
    case 'special_day': {
      const special = followables.specialDays[0]
      if (special) return { type, special_day: special.id }
      const scene = followables.scenes[0]
      return scene ? { type, scene: scene.id } : { type, special_day: '' }
    }
  }
}

/** Whether `entry` is the whole day. */
export function overrideEntryAllDay(entry: Pick<OverrideEntry, 'from' | 'to'>): boolean {
  return entry.from === entry.to
}

/** `25 Dec 2026`. */
export function overrideDateLabel(date: string): string {
  const [year, month, day] = date.split('-').map(Number)
  if (!year || !month || !day) return date
  return `${day} ${MONTH_SHORT[month - 1]} ${year}`
}

/** `Fri 25 Dec`, for the list of upcoming days. */
export function overrideDayLabel(date: string): string {
  const [year, month, day] = date.split('-').map(Number)
  const weekday = WEEKDAYS[(new Date(Date.UTC(year!, month! - 1, day!)).getUTCDay() + 6) % 7]!
  return `${SCHEDULE_DAY_LABELS[weekday]} ${day} ${MONTH_SHORT[month! - 1]}`
}

/** The days in words: `25 Dec every year`, `25 Dec 2026`, `20 Jul 2027 to 3 Aug 2027`, `Isla's birthday`, `Every day with the Birthday scene`. */
export function overrideDatesLabel(dates: OverrideDates, followables: OverrideFollowables): string {
  switch (dates.type) {
    case 'date': return overrideDateLabel(dates.date)
    case 'range': return `${overrideDateLabel(dates.from)} to ${overrideDateLabel(dates.to)}`
    case 'yearly': return `${dates.day} ${MONTH_SHORT[dates.month - 1] ?? '?'} every year`
    case 'special_day': {
      if (dates.special_day !== undefined) return followables.specialDays.find(day => day.id === dates.special_day)?.name ?? 'A deleted special day'
      const scene = followables.scenes.find(candidate => candidate.id === dates.scene)
      return scene ? `Every day with the ${scene.name} scene` : 'A deleted scene'
    }
  }
}

/** `All day` or `07:00–09:00`. */
export function overrideEntryLabel(entry: Pick<OverrideEntry, 'from' | 'to'>): string {
  return overrideEntryAllDay(entry) ? 'All day' : `${entry.from}–${entry.to}`
}

/** What an override does on its days, in a line: `Photo frame 20 min, all day; Screen off, 23:00–07:30`. */
export function overrideEntriesLabel(entries: readonly OverrideEntry[], layouts: readonly Pick<CustomLayout, 'id' | 'name'>[]): string {
  return entries.map(entry => `${scheduleActionLabel(entry.action as ScheduleAction, layouts)}, ${overrideEntryAllDay(entry) ? 'all day' : `${entry.from}–${entry.to}`}`).join('; ')
}

// ---------------------------------------------------------------------------
// Checks

function isIsoDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false
  const [year, month, day] = text.split('-').map(Number)
  const date = new Date(Date.UTC(year!, month! - 1, day!))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month! - 1 && date.getUTCDate() === day
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

/**
 * What is wrong with the overrides, at paths under `overrides.<n>`: `name`,
 * `dates`, `entries`, `entries.<m>`, `entries.<m>.to`, `entries.<m>.steps`,
 * `entries.<m>.steps.<k>`, in the words the editor shows. The server checks
 * the same.
 */
export function scheduleOverrideErrors(overrides: readonly Override[], context: ScheduleEditorContext & { followables: OverrideFollowables | null }): ScheduleEditorError[] {
  const errors: ScheduleEditorError[] = []
  if (overrides.length > MAX_OVERRIDES) errors.push({ path: 'overrides', message: `There can be at most ${MAX_OVERRIDES} overrides.` })
  overrides.forEach((override, index) => {
    const at = `overrides.${index}`
    const name = override.name.trim()
    if (name === '') errors.push({ path: `${at}.name`, message: 'Name is needed.' })
    else if (name.length > MAX_SCHEDULE_NAME) errors.push({ path: `${at}.name`, message: `Name must be at most ${MAX_SCHEDULE_NAME} characters.` })
    else if (overrides.some((other, otherIndex) => otherIndex < index && other.name.trim().toLowerCase() === name.toLowerCase())) errors.push({ path: `${at}.name`, message: 'Another override has this name.' })

    const dates = override.dates
    if (dates.type === 'date' && !isIsoDate(dates.date)) errors.push({ path: `${at}.dates`, message: 'Pick a date.' })
    if (dates.type === 'range') {
      if (!isIsoDate(dates.from) || !isIsoDate(dates.to)) errors.push({ path: `${at}.dates`, message: 'Pick both dates.' })
      else if (dates.to < dates.from) errors.push({ path: `${at}.dates`, message: 'The last day must not be before the first.' })
    }
    if (dates.type === 'yearly' && (dates.month < 1 || dates.month > 12 || dates.day < 1 || dates.day > MONTH_DAYS[dates.month - 1]!)) errors.push({ path: `${at}.dates`, message: 'That day is not in that month.' })
    if (dates.type === 'special_day') {
      if (dates.special_day === '') errors.push({ path: `${at}.dates`, message: 'Pick a special day or a scene. There are none yet: add one on the Special days tab.' })
      else if (context.followables) {
        // Only once the special days are known, so a slow read doesn't mark a good one as gone.
        const { specialDays, scenes } = context.followables
        if (dates.special_day !== undefined && !specialDays.some(day => day.id === dates.special_day)) errors.push({ path: `${at}.dates`, message: 'That special day no longer exists. Pick another.' })
        if (dates.scene !== undefined && !scenes.some(scene => scene.id === dates.scene)) errors.push({ path: `${at}.dates`, message: 'That scene no longer exists. Pick another.' })
      }
    }

    if (override.entries.length === 0) errors.push({ path: `${at}.entries`, message: 'Add at least one entry.' })
    if (override.entries.length > MAX_OVERRIDE_ENTRIES) errors.push({ path: `${at}.entries`, message: `An override can have at most ${MAX_OVERRIDE_ENTRIES} entries.` })
    override.entries.forEach((entry, entryIndex) => {
      const entryAt = `${at}.entries.${entryIndex}`
      if (!TIME.test(entry.from) || !TIME.test(entry.to)) errors.push({ path: `${entryAt}.to`, message: 'Give the start and end as 24-hour times, like 07:00 and 09:00.' })
      if (entry.action.type !== 'playlist') return
      if (entry.action.steps.length === 0) errors.push({ path: `${entryAt}.steps`, message: 'Add at least one step.' })
      if (entry.action.steps.length > MAX_STEPS) errors.push({ path: `${entryAt}.steps`, message: `A playlist can have at most ${MAX_STEPS} steps.` })
      entry.action.steps.forEach((step, stepIndex) => {
        const stepAt = `${entryAt}.steps.${stepIndex}`
        if (!Number.isInteger(step.seconds) || step.seconds < MIN_STEP_SECONDS) errors.push({ path: stepAt, message: `A step lasts at least ${MIN_STEP_SECONDS} seconds.` })
        else if (step.seconds > MAX_STEP_SECONDS) errors.push({ path: stepAt, message: 'A step lasts at most a day (1440 minutes).' })
        if (step.view === 'custom' && (!step.layout || !context.layouts.some(layout => layout.id === step.layout))) {
          errors.push({ path: stepAt, message: step.layout ? 'That layout no longer exists. Pick another.' : 'Pick a layout. There are none yet: add one on the Layouts tab.' })
        }
        if ((PHOTO_VIEWS as readonly View[]).includes(step.view) && !context.photosConfigured) errors.push({ path: stepAt, message: 'No photo source is set up, so this view would have nothing to show.' })
      })
    })
    const checkable = override.entries.map((entry, entryIndex) => ({ entry, entryIndex })).filter(({ entry }) => TIME.test(entry.from) && TIME.test(entry.to))
    for (const clash of overrideEntryOverlaps(checkable.map(({ entry }) => entry))) {
      const first = checkable[clash.first]!
      const second = checkable[clash.second]!
      errors.push({ path: `${at}.entries.${second.entryIndex}`, message: `${overrideEntryLabel(second.entry)} overlaps ${overrideEntryLabel(first.entry)}.` })
    }
  })
  return errors
}

// ---------------------------------------------------------------------------
// The days, and what they change

/**
 * The dates each special-day override covers from today to a year ahead, by
 * override id, worked out here from the special days as the server does for
 * the wall, so the editor's list of upcoming days follows a form that has not
 * been saved yet.
 */
export function scheduleOverrideDaysFrom(overrides: readonly Override[], specialDays: readonly SpecialDay[], today: string): Record<string, string[]> {
  const to = addDays(today, OVERRIDE_DAYS_AHEAD)
  return resolveOverrideDays({ overrides: [...overrides] }, specialDays, day => specialDayDatesBetween(day, today, to))
}

/** The days from `today` (included) to a year ahead that `override` covers. */
function daysCovered(override: Override, overrideDays: OverrideDays, today: string, count: number): string[] {
  const days: string[] = []
  for (let offset = 0; offset < count; offset++) {
    const date = addDays(today, offset)
    if (overrideCovers(override.dates, date, overrideDays[override.id])) days.push(date)
  }
  return days
}

/** Whether a higher override `above` leaves nothing of `below` on a day both cover: both replace the day (the higher decides), or the higher runs all day. */
function hides(above: Override, below: Override): boolean {
  return (above.mode === 'replace_day' && below.mode === 'replace_day') || above.entries.some(overrideEntryAllDay)
}

export interface OverrideReach {
  /** How many days from today to a year ahead the override covers. */
  days: number
  /** It has days, and on every one a higher override leaves nothing of it. */
  hidden: boolean
  /** The higher overrides that hide it, by name, when it is hidden. */
  hiddenBy: string[]
}

/** For each override, in order: how many days ahead it has, and whether higher ones hide it completely (docs/schedules-plan.md §1). Only overrides whose dates make sense are counted. */
export function scheduleOverrideReach(overrides: readonly Override[], overrideDays: OverrideDays, timeZone: string, now: Date): OverrideReach[] {
  const today = todayIn(now, timeZone)
  const count = OVERRIDE_DAYS_AHEAD + 1
  const covered = overrides.map(override => new Set(daysCovered(override, overrideDays, today, count)))
  return overrides.map((override, index) => {
    const days = covered[index]!
    if (days.size === 0) return { days: 0, hidden: false, hiddenBy: [] }
    const hiddenBy = new Set<string>()
    for (const day of days) {
      const above = overrides.findIndex((candidate, at) => at < index && covered[at]!.has(day) && hides(candidate, override))
      if (above === -1) return { days: days.size, hidden: false, hiddenBy: [] }
      hiddenBy.add(overrides[above]!.name.trim() || `Override ${above + 1}`)
    }
    return { days: days.size, hidden: true, hiddenBy: [...hiddenBy] }
  })
}

export interface UpcomingOverrideDay {
  date: string
  /** `Fri 25 Dec`. */
  label: string
  /** One line per override in charge that day, highest first: `Christmas Day replaces the day: Christmas scene 10 min, all day`. */
  lines: string[]
}

/** The next `days` days (from today) that an override changes, each with what changes, as the editor lists them under the overrides. */
export function upcomingOverrideDays(overrides: readonly Override[], overrideDays: OverrideDays, timeZone: string, now: Date, layouts: readonly Pick<CustomLayout, 'id' | 'name'>[], days = 14): UpcomingOverrideDay[] {
  const today = todayIn(now, timeZone)
  const upcoming: UpcomingOverrideDay[] = []
  for (let offset = 0; offset < days; offset++) {
    const date = addDays(today, offset)
    const covering = overrides.filter(override => overrideCovers(override.dates, date, overrideDays[override.id]))
    if (covering.length === 0) continue
    const lines: string[] = []
    let replaced = false
    let allDay = false
    for (const override of covering) {
      // Below one that runs all day, or a second "replace the day", nothing of it shows.
      if (allDay || (replaced && override.mode === 'replace_day')) continue
      const name = override.name.trim() || 'An override'
      const how = override.mode === 'replace_day' ? 'replaces the day' : 'on top'
      lines.push(`${name} ${how}: ${overrideEntriesLabel(override.entries, layouts)}`)
      if (override.mode === 'replace_day') replaced = true
      if (override.entries.some(overrideEntryAllDay)) allDay = true
    }
    upcoming.push({ date, label: offset === 0 ? `Today, ${overrideDayLabel(date)}` : overrideDayLabel(date), lines })
  }
  return upcoming
}
