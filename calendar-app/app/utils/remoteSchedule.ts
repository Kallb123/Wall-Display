import type { ScheduleRun as RunState } from '../../shared/display'
import type { CustomLayout } from '../../shared/layouts'
import { entryAt, scheduleAt } from '../../shared/schedules'
import type { OverrideDays, Schedule } from '../../shared/schedules'
import { scheduleClockLabel, scheduleStepLabel } from './scheduleEditor'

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
): RemoteScheduleStatus | null {
  if (!run || !schedule || schedule.id !== run.id) return null
  const anchor = run.anchor ? { window_start: new Date(run.anchor.window_start), at: new Date(run.anchor.at) } : null
  const at = scheduleAt(schedule, timeZone, now, { anchor }, overrideDays)
  const entry = entryAt(schedule, at)
  const override = at.override === null ? null : schedule.overrides[at.override]?.name ?? null
  const playlist = entry?.action.type === 'playlist' ? entry.action.steps : null
  const canNext = playlist !== null && playlist.length > 1
  const clock = (instant: Date) => scheduleClockLabel(instant, timeZone, now)

  if (run.paused_by === 'night') {
    return { title: 'Paused for the night', detail: 'It picks up again when the room is light', override, paused: 'night', canNext, canPause: false }
  }
  if (run.paused_by === 'manual') {
    const until = run.paused_until ? new Date(run.paused_until) : null
    return { title: 'Paused', detail: until && until.getTime() > now.getTime() ? `until ${clock(until)}` : 'until the next entry', override, paused: 'manual', canNext, canPause: false }
  }

  if (entry === null) {
    // A gap: the wall stays as it is until the next entry starts.
    const next = at.next_change_at
    return { title: 'Between entries', detail: next ? `The wall stays as it is until ${clock(next)}` : 'The wall stays as it is', override, paused: null, canNext: false, canPause: false }
  }
  if (entry.action.type === 'screen_off') {
    return { title: 'Screen off', detail: at.window ? `until ${clock(at.window.end)}` : null, override, paused: null, canNext: false, canPause: true }
  }

  const step = playlist![at.step ?? 0]!
  const title = scheduleStepLabel(step, layouts)
  const change = at.next_change_at
  if (!change) return { title, detail: null, override, paused: null, canNext, canPause: true }
  const after = scheduleAt(schedule, timeZone, change, { anchor }, overrideDays)
  const afterEntry = entryAt(schedule, after)
  let then: string
  if (afterEntry === null) then = 'then the wall stays as it is'
  else if (afterEntry.action.type === 'screen_off') then = 'then the screen goes off'
  else then = `then ${scheduleStepLabel(afterEntry.action.steps[after.step ?? 0]!, layouts)}`
  // A single-step playlist (or the last step before the window ends) reads better against the clock.
  const left = playlist!.length > 1 && after.entry === at.entry && after.override === at.override ? timeLeftLabel(change.getTime() - now.getTime()) : `until ${clock(change)}`
  return { title, detail: `${left}, ${then}`, override, paused: null, canNext, canPause: true }
}
