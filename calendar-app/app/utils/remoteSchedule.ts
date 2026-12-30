import type { ScheduleRun as RunState } from '../../shared/display'
import type { CustomLayout } from '../../shared/layouts'
import { entryAt, scheduleAt } from '../../shared/schedules'
import type { OverrideDays, Schedule, ScheduleAnchor } from '../../shared/schedules'
import { WEEKDAYS } from '../../shared/schedule-windows'
import { wallTimeOf, zonedWallTimeToUtc } from '../../shared/zoned-time'
import type { ScheduleSceneNames } from './scheduleEditor'
import { SCHEDULE_DAY_LABELS, scheduleClockLabel, scheduleStepLabel } from './scheduleEditor'

// The remote's Schedule section (docs/schedules-plan.md §1, PR P.5), as pure
// functions: what the schedule is doing now and what comes next, in a line or
// two, and which of Pause, Resume and Next step make sense. The server owns the
// run (`state.schedule`); this only reads it, with the library and the clock,
// so the "3 min left" counts down between the server's messages.

/** How long the remote's Pause holds the schedule, in minutes. */
export const REMOTE_PAUSE_MINUTES = 30

export interface RemoteScheduleStatus {
  /** The first line: `Month`, `Screen off`, `Paused`, `Between entries`. */
  title: string
  /** The second: `3 min left, then Agenda`, `until 06:30`, `until 10:12`, or null. */
  detail: string | null
  /** The name of the date override in charge (PR P.9), or null when the week's own entries (or a gap) are. */
  override: string | null
  paused: 'manual' | 'night' | null
  /** Next step moves something: a playlist of two or more steps is in force. */
  canNext: boolean
  /** Pause holds something back: an entry is in force and nothing has paused it. */
  canPause: boolean
}

/** `3 min left`, `under a minute left`, `1 h 20 min left`. */
export function timeLeftLabel(ms: number): string {
  const minutes = Math.ceil(ms / 60_000)
  if (ms < 60_000) return 'under a minute left'
  if (minutes < 60) return `${minutes} min left`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours} h left` : `${hours} h ${rest} min left`
}

/** Where "next step" restarted the run's cycle from, as the evaluator takes it. */
function anchorOf({ anchor }: RunState): ScheduleAnchor | null {
  return anchor ? { window_start: new Date(anchor.window_start), at: new Date(anchor.at) } : null
}

/** The name of the date override in charge, or null when none is. */
function overrideName(schedule: Schedule, index: number | null): string | null {
  return index === null ? null : schedule.overrides[index]?.name ?? null
}

/**
 * What the remote says about the display's schedule now. Null with no
 * schedule running, or when the run's schedule is not in the library the
 * remote has (it has been deleted, or the list hasn't arrived yet).
 */
export function remoteScheduleStatus(
  run: RunState | null,
  schedule: Schedule | null,
  timeZone: string,
  now: Date,
  layouts: readonly Pick<CustomLayout, 'id' | 'name'>[],
  /** The dates the server resolved for the schedule's special-day overrides. */
  overrideDays: OverrideDays = {},
  /** The scenes a scene step can show, to name one (PR P.10). */
  scenes: ScheduleSceneNames = [],
): RemoteScheduleStatus | null {
  if (!run || !schedule || schedule.id !== run.id) return null
  const anchor = anchorOf(run)
  const look = (instant: Date) => {
    const at = scheduleAt(schedule, timeZone, instant, { anchor }, overrideDays)
    return { at, action: entryAt(schedule, at)?.action ?? null }
  }
  const { at, action } = look(now)
  const steps = action?.type === 'playlist' ? action.steps : []
  const canNext = steps.length > 1
  const until = (instant: Date) => `until ${scheduleClockLabel(instant, timeZone, now)}`
  const status = {
    override: overrideName(schedule, at.override),
    paused: run.paused_by,
    canNext,
    canPause: run.paused_by === null && action !== null,
  }

  if (run.paused_by !== null) return { ...status, ...pausedLines(run, now, until) }

  const change = at.next_change_at
  // A gap: the wall stays as it is until the next entry starts.
  if (action === null) return { ...status, title: 'Between entries', detail: `The wall stays as it is${change ? ` ${until(change)}` : ''}` }
  if (action.type === 'screen_off') return { ...status, title: 'Screen off', detail: at.window ? until(at.window.end) : null }

  const title = scheduleStepLabel(steps[at.step ?? 0]!, layouts, scenes)
  if (!change) return { ...status, title, detail: null }
  const after = look(change)
  // A single-step playlist (or the last step before the window ends) reads better against the clock.
  const isStepNext = canNext && after.at.entry === at.entry && after.at.override === at.override
  const left = isStepNext ? timeLeftLabel(change.getTime() - now.getTime()) : until(change)
  return { ...status, title, detail: `${left}, then ${afterLabel(after.action, after.at.step, layouts, scenes)}` }
}

/** The two lines of a paused schedule. */
function pausedLines(run: RunState, now: Date, until: (instant: Date) => string): Pick<RemoteScheduleStatus, 'title' | 'detail'> {
  if (run.paused_by === 'night') return { title: 'Paused for the night', detail: 'It picks up again when the room is light' }
  const end = run.paused_until ? new Date(run.paused_until) : null
  return { title: 'Paused', detail: end && end > now ? until(end) : 'until the next entry' }
}

/** What the wall does once the schedule moves on to `action`, for "3 min left, then ...". */
function afterLabel(action: Schedule['entries'][number]['action'] | null, step: number | null, layouts: readonly Pick<CustomLayout, 'id' | 'name'>[], scenes: ScheduleSceneNames): string {
  if (action === null) return 'the wall stays as it is'
  return action.type === 'screen_off' ? 'the screen goes off' : scheduleStepLabel(action.steps[step ?? 0]!, layouts, scenes)
}

// The remote's "For" picker (docs/schedules-plan.md §1, PR P.9): run a schedule
// until the end of a day instead of from now on. Every choice is a local
// midnight (so DST is right) that ends a day; the server takes at most 30
// days ahead, so the furthest choice is the end of day 28.

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAY_MS = 24 * 60 * 60 * 1000
const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

/** `Thu 17 Dec` for a calendar day. */
function dayLabel(year: number, month: number, day: number): string {
  const weekday = WEEKDAYS[(new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7]!
  const date = new Date(Date.UTC(year, month - 1, day))
  return `${SCHEDULE_DAY_LABELS[weekday]} ${date.getUTCDate()} ${MONTH_LABELS[date.getUTCMonth()]}`
}

/** The choices of the remote's For picker: each value is the ISO instant a day ends (a local midnight in `timeZone`). */
export function scheduleUntilChoices(now: Date, timeZone: string): { value: string, label: string }[] {
  const today = wallTimeOf(now, timeZone)
  /** The end of the day `ahead` days after today (0 is today). */
  const endOf = (ahead: number) => zonedWallTimeToUtc({ year: today.year, month: today.month, day: today.day + ahead + 1 }, timeZone).toISOString()
  const choices = [
    { value: endOf(0), label: 'Rest of today' },
    { value: endOf(1), label: 'Until end of tomorrow' },
  ]
  // Within the week the weekday names the day; the labels stay short enough for the picker on a phone, and the line under it gives the date.
  for (let ahead = 2; ahead <= 6; ahead++) {
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + ahead))
    choices.push({ value: endOf(ahead), label: `Until end of ${WEEKDAY_NAMES[(date.getUTCDay() + 6) % 7]}` })
  }
  choices.push({ value: endOf(13), label: 'For 2 weeks' }, { value: endOf(27), label: 'For 4 weeks' })
  return choices
}

/** What a run-until instant says: `until midnight`, `until the end of tomorrow`, `until the end of Sun 21 Dec`, `until 14:30`, `until Sun 21 Dec 14:30`. */
export function scheduleUntilLabel(until: Date, timeZone: string, now: Date): string {
  const wall = wallTimeOf(until, timeZone)
  const today = wallTimeOf(now, timeZone)
  const startOfToday = Date.UTC(today.year, today.month - 1, today.day)
  if (wall.hour === 0 && wall.minute === 0 && wall.second === 0) {
    // A midnight ends the day before it.
    const ended = new Date(Date.UTC(wall.year, wall.month - 1, wall.day - 1))
    const ahead = Math.round((ended.getTime() - startOfToday) / DAY_MS)
    if (ahead === 0) return 'until midnight'
    if (ahead === 1) return 'until the end of tomorrow'
    return `until the end of ${dayLabel(ended.getUTCFullYear(), ended.getUTCMonth() + 1, ended.getUTCDate())}`
  }
  const time = `${String(wall.hour).padStart(2, '0')}:${String(wall.minute).padStart(2, '0')}`
  if (Date.UTC(wall.year, wall.month - 1, wall.day) === startOfToday) return `until ${time}`
  return `until ${dayLabel(wall.year, wall.month, wall.day)} ${time}`
}
