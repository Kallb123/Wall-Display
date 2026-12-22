import { PHOTO_VIEWS } from '../../shared/display'
import type { CustomLayout } from '../../shared/layouts'
import { entryAt, entryOverlaps, MAX_ENTRIES, MAX_SCHEDULE_NAME, MAX_STEP_SECONDS, MAX_STEPS, MIN_STEP_SECONDS, scheduleAt, scheduleInputSchema } from '../../shared/schedules'
import type { OverrideDays, Schedule, ScheduleEntry, ScheduleInput, ScheduleStep, StepView } from '../../shared/schedules'
import type { SpecialDayScene } from '../../shared/special-days'
import { choiceIdOf, layoutChoices } from '../../shared/premade-layouts'
import { sameJson } from '../../shared/same-json'
import { WEEKDAYS } from '../../shared/schedule-windows'
import type { Weekday } from '../../shared/schedule-windows'
import { wallTimeOf } from '../../shared/zoned-time'
import { daysLabel } from './settings'

// The Schedules tab's editor (docs/schedules-plan.md §1, PR P.4), as pure
// functions: a new schedule and its parts, the words for days, times and
// durations, the checks the form runs as you type, the bars of the week strip
// and the "Right now this shows…" line. The names start with `schedule` where
// they might clash, because Nuxt auto-imports every export of app/utils into
// one namespace (layoutEditor.ts already has `inputOf` and `editorErrors`).

/** A step a new playlist (or an added step) starts with: the month for 5 minutes. */
export function newScheduleStep(): ScheduleStep {
  return { view: 'month', seconds: 5 * 60 }
}

/** The entry "Add an entry" adds: every day from 07:00 to 22:00, the month for 5 minutes. */
export function newScheduleEntry(): ScheduleEntry {
  return { days: [...WEEKDAYS], from: '07:00', to: '22:00', action: { type: 'playlist', steps: [newScheduleStep()] } }
}

/** A new schedule's form: no name, and one entry to start from. */
export function newScheduleInput(): ScheduleInput {
  return { name: '', entries: [newScheduleEntry()], overrides: [] }
}

/** A saved schedule as the form edits it: a deep copy without its id. */
export function scheduleInputOf(schedule: Schedule): ScheduleInput {
  // A JSON copy, not `structuredClone`: the schedule comes from the manager's reactive list, and a Vue proxy can't be structured-cloned (DataCloneError).
  return JSON.parse(JSON.stringify({ name: schedule.name, entries: schedule.entries, overrides: schedule.overrides ?? [] })) as ScheduleInput
}

/** Whether two forms say the same thing: compared as they will be sent (names trimmed, days in week order), with the keys in any order. */
export function sameScheduleInput(a: ScheduleInput, b: ScheduleInput): boolean {
  return sameJson(scheduleBody(a), scheduleBody(b))
}

/** What a form sends: the name trimmed and every entry's days in week order. */
export function scheduleBody(draft: ScheduleInput): ScheduleInput {
  return {
    name: draft.name.trim(),
    entries: draft.entries.map(entry => ({ ...entry, days: WEEKDAYS.filter(day => entry.days.includes(day)) })),
    // The overrides' names trimmed; the rest is as the overrides list left it.
    overrides: draft.overrides.map(override => ({ ...override, name: override.name.trim() })),
  }
}

// ---------------------------------------------------------------------------
// Days, times and durations in words

export const SCHEDULE_DAY_LABELS: Record<Weekday, string> = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' }

/** The quick choices above the day chips. */
export const SCHEDULE_DAY_PRESETS: readonly { label: string, days: readonly Weekday[] }[] = [
  { label: 'Every day', days: WEEKDAYS },
  { label: 'Weekdays', days: ['mon', 'tue', 'wed', 'thu', 'fri'] },
  { label: 'Weekends', days: ['sat', 'sun'] },
]

/** Whether `days` are exactly the preset's. */
export function isDayPreset(days: readonly Weekday[], preset: readonly Weekday[]): boolean {
  return days.length === preset.length && preset.every(day => days.includes(day))
}

/** `days` with `day` added or taken away, in week order. */
export function toggleScheduleDay(days: readonly Weekday[], day: Weekday): Weekday[] {
  const on = days.includes(day)
  return WEEKDAYS.filter(candidate => candidate === day ? !on : days.includes(candidate))
}

/** `Weekdays 06:30–08:30`, or `No days 06:30–08:30` before any day is chosen. A window past midnight reads as it is written: `Every day 22:30–06:30`. */
export function scheduleEntryLabel(entry: Pick<ScheduleEntry, 'days' | 'from' | 'to'>): string {
  return `${entry.days.length === 0 ? 'No days' : daysLabel(entry.days)} ${entry.from}–${entry.to}`
}

/** A time as typed, made `HH:MM` where it can be (`6:30`, `0630` and `6.30` are all `06:30`); anything else is kept as typed, for the checks to name. */
export function normaliseClockTime(typed: string): string {
  const match = /^(\d{1,2})[:.]?(\d{2})$/.exec(typed.trim())
  if (!match) return typed.trim()
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour > 23 || minute > 59) return typed.trim()
  return `${String(hour).padStart(2, '0')}:${match[2]}`
}

/** Whether the window ends the next day. */
export function runsPastMidnight(entry: Pick<ScheduleEntry, 'from' | 'to'>): boolean {
  return entry.to < entry.from
}

/** A step's length split for the form's two boxes. */
export function durationParts(seconds: number): { minutes: number, seconds: number } {
  return { minutes: Math.floor(seconds / 60), seconds: seconds % 60 }
}

/** `5 min`, `1 h 30 min`, `45 s`, `2 min 30 s`. */
export function stepDurationLabel(seconds: number): string {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const rest = seconds % 60
  const parts: string[] = []
  if (hours) parts.push(`${hours} h`)
  if (minutes) parts.push(`${minutes} min`)
  if (rest || parts.length === 0) parts.push(`${rest} s`)
  return parts.join(' ')
}

/** The scenes a scene step can show (PR P.10), by id and name. */
export type ScheduleSceneNames = readonly Pick<SpecialDayScene, 'id' | 'name'>[]

/** What a step shows, in words: a layout by its name, or a scene as `Christmas scene` (just `Scene` where the scenes aren't known, or it has gone). */
export function scheduleStepLabel(step: Pick<ScheduleStep, 'view' | 'layout' | 'scene'>, layouts: readonly Pick<CustomLayout, 'id' | 'name'>[], scenes: ScheduleSceneNames = []): string {
  if (step.view === 'scene') {
    const scene = scenes.find(candidate => candidate.id === step.scene)
    return scene ? `${scene.name} scene` : 'Scene'
  }
  const id = choiceIdOf({ view: step.view, layout: step.layout })
  return layoutChoices(layouts).find(choice => choice.id === id)?.name ?? 'Deleted layout'
}

/** What an entry does, in a line: `Agenda 2 min → Month 3 min`, or `Screen off`. */
export function scheduleActionLabel(action: ScheduleEntry['action'], layouts: readonly Pick<CustomLayout, 'id' | 'name'>[], scenes: ScheduleSceneNames = []): string {
  if (action.type === 'screen_off') return action.wake_on_presence ? 'Screen off (wakes for someone there)' : 'Screen off'
  return action.steps.map(step => `${scheduleStepLabel(step, layouts, scenes)} ${stepDurationLabel(step.seconds)}`).join(' → ')
}

/** Whether the step's view shows photos, so it can take a photo feed. A custom layout's photo pane has a feed of its own, which a step's feed comes before. A scene step shows none. */
export function stepTakesPhotoFeed(view: StepView): boolean {
  return (PHOTO_VIEWS as readonly StepView[]).includes(view) || view === 'custom'
}

/** Whether a step's view needs a photo source to show anything. */
export function stepNeedsPhotos(view: StepView): boolean {
  return (PHOTO_VIEWS as readonly StepView[]).includes(view)
}

// ---------------------------------------------------------------------------
// Editing a playlist

/** The list with the item at `index` moved one place up (`-1`) or down (`1`), or the same list when it cannot go. */
export function moveScheduleItem<T>(list: readonly T[], index: number, delta: -1 | 1): T[] {
  const to = index + delta
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return [...list]
  const next = [...list]
  ;[next[index], next[to]] = [next[to]!, next[index]!]
  return next
}

/** A step changed to show `view`: a custom one gets the first layout (or none, which the checks then name), a scene step the first scene (likewise), any other loses both, and a feed is dropped where the view shows no photos. */
export function stepWithView(step: ScheduleStep, view: StepView, layouts: readonly Pick<CustomLayout, 'id'>[], scenes: readonly Pick<SpecialDayScene, 'id'>[] = []): ScheduleStep {
  const { layout: _layout, photo_feed: feed, scene: _scene, ...rest } = step
  const next: ScheduleStep = { ...rest, view }
  if (view === 'custom') {
    const layout = step.layout ?? layouts[0]?.id
    if (layout) next.layout = layout
  }
  if (view === 'scene') {
    const scene = step.scene ?? scenes[0]?.id
    if (scene) next.scene = scene
  }
  if (feed !== undefined && stepTakesPhotoFeed(view)) next.photo_feed = feed
  return next
}

/** A step with its length set from the form's minutes and seconds (blank boxes count as 0). Not clamped: the checks say when it is out of range. */
export function stepWithDuration(step: ScheduleStep, minutes: number, seconds: number): ScheduleStep {
  const total = Math.round((Number.isFinite(minutes) ? minutes : 0) * 60 + (Number.isFinite(seconds) ? seconds : 0))
  return { ...step, seconds: total }
}

// ---------------------------------------------------------------------------
// Checks

export interface ScheduleEditorError {
  /** `name`, `entries.2`, `entries.2.days`, `entries.2.to`, `entries.2.steps.1`. */
  path: string
  message: string
}

export interface ScheduleEditorContext {
  /** The custom layouts there are, for a custom step's layout. */
  layouts: readonly Pick<CustomLayout, 'id'>[]
  /** A photo source is set up, so a photo step can show something. */
  photosConfigured: boolean
  /** The other schedules' names, to refuse a clash (any case) before the server does. */
  otherNames?: readonly string[]
  /** The special day scenes there are, for a scene step (PR P.10). Left out while they aren't known, which leaves that check out. */
  scenes?: readonly Pick<SpecialDayScene, 'id'>[]
}

/** What is wrong with one step, in the editor's words: its length, its layout, its scene, and a photo view with no photo source. Shared by the week and the overrides. */
export function scheduleStepErrors(step: ScheduleStep, context: Pick<ScheduleEditorContext, 'layouts' | 'photosConfigured' | 'scenes'>): string[] {
  const errors: string[] = []
  if (!Number.isInteger(step.seconds) || step.seconds < MIN_STEP_SECONDS) errors.push(`A step lasts at least ${MIN_STEP_SECONDS} seconds.`)
  else if (step.seconds > MAX_STEP_SECONDS) errors.push('A step lasts at most a day (1440 minutes).')
  if (step.view === 'custom' && (!step.layout || !context.layouts.some(layout => layout.id === step.layout))) {
    errors.push(step.layout ? 'That layout no longer exists. Pick another.' : 'Pick a layout.')
  }
  if (step.view === 'scene') {
    if (!step.scene) errors.push('Pick a scene. There are none yet: add one on the Special days tab.')
    else if (context.scenes && !context.scenes.some(scene => scene.id === step.scene)) errors.push('That scene no longer exists. Pick another.')
  }
  if (stepNeedsPhotos(step.view) && !context.photosConfigured) errors.push('No photo source is set up, so this layout would have nothing to show.')
  return errors
}

/**
 * What is wrong with the form, in the words the editor shows under each part.
 * Save is refused while there is anything. The server checks the same and
 * more, and says so in its own words if something slips through.
 */
export function scheduleEditorErrors(draft: ScheduleInput, context: ScheduleEditorContext): ScheduleEditorError[] {
  const errors: ScheduleEditorError[] = []
  const name = draft.name.trim()
  if (name === '') errors.push({ path: 'name', message: 'is needed' })
  else if (name.length > MAX_SCHEDULE_NAME) errors.push({ path: 'name', message: `must be at most ${MAX_SCHEDULE_NAME} characters` })
  else if (context.otherNames?.some(other => other.toLowerCase() === name.toLowerCase())) errors.push({ path: 'name', message: 'is taken by another schedule' })

  if (draft.entries.length > MAX_ENTRIES) errors.push({ path: 'entries', message: `There can be at most ${MAX_ENTRIES} entries.` })

  draft.entries.forEach((entry, index) => {
    const at = `entries.${index}`
    if (entry.days.length === 0) errors.push({ path: `${at}.days`, message: 'Pick at least one day.' })
    if (entry.from === entry.to) errors.push({ path: `${at}.to`, message: 'The window must end at another time than it starts.' })
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(entry.from) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(entry.to)) errors.push({ path: `${at}.to`, message: 'Give the start and end as 24-hour times, like 06:30 and 22:00.' })
    if (entry.action.type !== 'playlist') return
    if (entry.action.steps.length === 0) errors.push({ path: `${at}.steps`, message: 'Add at least one step.' })
    if (entry.action.steps.length > MAX_STEPS) errors.push({ path: `${at}.steps`, message: `A playlist can have at most ${MAX_STEPS} steps.` })
    entry.action.steps.forEach((step, stepIndex) => {
      for (const message of scheduleStepErrors(step, context)) errors.push({ path: `${at}.steps.${stepIndex}`, message })
    })
  })

  // Only windows that make sense can clash.
  const checkable = draft.entries.map((entry, index) => ({ entry, index })).filter(({ entry }) => entry.days.length > 0 && entry.from !== entry.to)
  for (const clash of entryOverlaps(checkable.map(({ entry }) => entry))) {
    const first = checkable[clash.first]!
    const second = checkable[clash.second]!
    errors.push({ path: `entries.${second.index}`, message: `${scheduleEntryLabel(second.entry)} overlaps ${scheduleEntryLabel(first.entry)}.` })
  }
  return errors
}

/** The indexes of the entries that overlap another, for the week strip to draw in red. */
export function clashingEntries(entries: readonly ScheduleEntry[]): Set<number> {
  const checkable = entries.map((entry, index) => ({ entry, index })).filter(({ entry }) => entry.days.length > 0 && entry.from !== entry.to)
  const clashing = new Set<number>()
  for (const clash of entryOverlaps(checkable.map(({ entry }) => entry))) {
    clashing.add(checkable[clash.first]!.index)
    clashing.add(checkable[clash.second]!.index)
  }
  return clashing
}

// ---------------------------------------------------------------------------
// The week strip

export interface WeekStripBar {
  /** The row: 0 for Monday. */
  day: number
  /** Minutes from the row's midnight, start included and end not. */
  start: number
  end: number
  /** The entry's index, and its number as the list shows it (from 1). */
  entry: number
  kind: 'playlist' | 'screen_off'
  clash: boolean
  /** True for the part of a window past midnight, drawn on the next day's row. */
  continued: boolean
}

const DAY_MINUTES = 24 * 60

function clockMinutes(time: string): number {
  const [hour, minute] = time.split(':').map(Number)
  return (hour ?? 0) * 60 + (minute ?? 0)
}

/** Every entry's windows as bars on a week of rows from Monday, a window past midnight split onto the next day's row (Sunday's onto Monday's). */
export function weekStripBars(entries: readonly ScheduleEntry[]): WeekStripBar[] {
  const clashing = clashingEntries(entries)
  const bars: WeekStripBar[] = []
  entries.forEach((entry, index) => {
    if (entry.from === entry.to) return
    const from = clockMinutes(entry.from)
    const to = clockMinutes(entry.to)
    const base = { entry: index, kind: entry.action.type, clash: clashing.has(index) }
    for (const weekday of entry.days) {
      const day = WEEKDAYS.indexOf(weekday)
      if (to > from) {
        bars.push({ ...base, day, start: from, end: to, continued: false })
      } else {
        bars.push({ ...base, day, start: from, end: DAY_MINUTES, continued: false })
        if (to > 0) bars.push({ ...base, day: (day + 1) % 7, start: 0, end: to, continued: true })
      }
    }
  })
  return bars
}

/** Where `now` is on the week strip, in the schedule's time zone: the row (0 for Monday) and the minutes into it. */
export function weekStripNow(now: Date, timeZone: string): { day: number, minutes: number } {
  const wall = wallTimeOf(now, timeZone)
  const weekday = (new Date(Date.UTC(wall.year, wall.month - 1, wall.day)).getUTCDay() + 6) % 7
  return { day: weekday, minutes: wall.hour * 60 + wall.minute }
}

// ---------------------------------------------------------------------------
// Right now

/** `17:42` for a time today in the zone, or `Mon 06:30` for another day. */
export function scheduleClockLabel(instant: Date, timeZone: string, now: Date): string {
  const wall = wallTimeOf(instant, timeZone)
  const time = `${String(wall.hour).padStart(2, '0')}:${String(wall.minute).padStart(2, '0')}`
  const today = wallTimeOf(now, timeZone)
  if (wall.year === today.year && wall.month === today.month && wall.day === today.day) return time
  const weekday = WEEKDAYS[(new Date(Date.UTC(wall.year, wall.month - 1, wall.day)).getUTCDay() + 6) % 7]!
  return `${SCHEDULE_DAY_LABELS[weekday]} ${time}`
}

/**
 * The line under the week strip: what the schedule as drawn would show now,
 * and what comes next. `Right now this shows Month, then Agenda at 17:42`,
 * `Right now the screen is off, until 06:30`, `Right now no entry is in force.
 * The next starts Mon 06:30.` Null while the form has clashes or no entries,
 * which the checks speak for.
 */
export function scheduleNowLine(draft: ScheduleInput, timeZone: string, now: Date, layouts: readonly Pick<CustomLayout, 'id' | 'name'>[], overrideDays: OverrideDays = {}, scenes: ScheduleSceneNames = []): string | null {
  const parsed = scheduleInputSchema.safeParse(draft)
  if (!parsed.success || parsed.data.entries.length === 0) return null
  const schedule = parsed.data
  const at = scheduleAt(schedule, timeZone, now, {}, overrideDays)
  const change = at.next_change_at
  if (at.entry === null) {
    return change ? `Right now no entry is in force, so the wall stays as it is. The next starts ${scheduleClockLabel(change, timeZone, now)}.` : 'Right now no entry is in force, so the wall stays as it is.'
  }
  const entry = entryAt(schedule, at)!
  // An override in charge is named, as `Christmas Day: Photo frame`.
  const overrideName = at.override === null ? null : schedule.overrides[at.override]!.name
  if (entry.action.type === 'screen_off') {
    const off = at.window ? `the screen is off, until ${scheduleClockLabel(at.window.end, timeZone, now)}` : 'the screen is off'
    return `Right now ${overrideName === null ? '' : `${overrideName}: `}${off}.`
  }
  const step = entry.action.steps[at.step ?? 0]!
  const showing = scheduleStepLabel(step, layouts, scenes)
  const lead = overrideName === null ? 'Right now this shows' : `Right now ${overrideName}: this shows`
  if (!change) return `${lead} ${showing}.`
  const after = scheduleAt(schedule, timeZone, change, {}, overrideDays)
  const afterEntry = entryAt(schedule, after)
  let next: string
  if (afterEntry === null) next = 'then the wall stays as it is'
  else if (afterEntry.action.type === 'screen_off') next = 'then the screen goes off'
  else next = `then ${scheduleStepLabel(afterEntry.action.steps[after.step ?? 0]!, layouts, scenes)}`
  return `${lead} ${showing}, ${next} at ${scheduleClockLabel(change, timeZone, now)}.`
}
