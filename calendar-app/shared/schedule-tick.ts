import type { DisplayState, ScheduleRun, View } from './display'
import { entryAt, SCENE_STEP_VIEW, scheduleAt } from './schedules'
import type { OverrideDays, Schedule, ScheduleAnchor, ScheduleRun as EvaluatorRun } from './schedules'

// One tick of a display's schedule (docs/schedules-plan.md §2.3), shared by
// the server's runner (server/control/runner.ts, PR P.3) and the wall's own
// runner while it is offline (app/composables/useScheduleRunner.ts, PR P.6),
// so the two apply the same rules and reach the same state. `evaluateSchedule`
// says what the clock says; `applyScheduleTick` applies it to the state: the
// step's view, the screen at a screen-off window's edges, and the pause. Pure:
// no clock of its own and no I/O.

/** What the clock says the display's schedule is doing now: `scheduleAt`'s answer, with the step's view to show. */
export interface ScheduleTick {
  /** The schedule's id, or null when the display runs none (or the one it names is not in the library). */
  schedule: string | null
  /** The id of the override whose entry is in force, or null for the week's (or a gap). */
  override: string | null
  entry: number | null
  window_start: string | null
  entry_ends_at: string | null
  kind: 'playlist' | 'screen_off' | null
  step: number | null
  wake_on_presence: boolean
  /** What the step shows, or null when nothing is to be shown (a gap, a screen-off entry, or a step whose layout or scene is not there). A scene step shows `SCENE_STEP_VIEW` with its `scene`. */
  show: { view: View, layout: string | null, photo_feed: string | null, scene: string | null } | null
}

export const NO_SCHEDULE_TICK: ScheduleTick = { schedule: null, override: null, entry: null, window_start: null, entry_ends_at: null, kind: null, step: null, wake_on_presence: false, show: null }

/** The parts of the state's run the evaluator reads. */
export function evaluatorRun(run: ScheduleRun | null): EvaluatorRun {
  if (run === null) return {}
  const anchor: ScheduleAnchor | null = run.anchor === null ? null : { window_start: new Date(run.anchor.window_start), at: new Date(run.anchor.at) }
  return { anchor, paused_until: run.paused_until === null ? null : new Date(run.paused_until) }
}

const iso = (date: Date | null) => date === null ? null : date.toISOString()

export interface EvaluatedSchedule {
  tick: ScheduleTick
  /** When to look again: the next step, entry boundary or pause end, or null for nothing within the look-ahead. */
  nextAt: Date | null
  /** The layout a custom step names that is not in `layoutIds`, so that step shows nothing, or null. */
  missingLayout: string | null
  /** The scene a scene step names that is not in `sceneIds`, so that step shows nothing (PR P.10), or null. */
  missingScene: string | null
}

/**
 * What `schedule` does at `at` for a display whose state's run is `run`, as the
 * tick to apply. `schedule` undefined (none chosen, or not in the library)
 * gives the tick that ends any run. A custom step whose layout is not in
 * `layoutIds` shows nothing, and so does a scene step whose scene is not in
 * `sceneIds` (left out: every scene is taken to be there).
 */
export function evaluateSchedule(schedule: Schedule | undefined, timeZone: string, at: Date, run: ScheduleRun | null, layoutIds: readonly string[], overrideDays: OverrideDays = {}, sceneIds?: readonly string[]): EvaluatedSchedule {
  if (schedule === undefined) return { tick: NO_SCHEDULE_TICK, nextAt: null, missingLayout: null, missingScene: null }
  const own = run?.id === schedule.id ? run : null
  const answer = scheduleAt(schedule, timeZone, at, evaluatorRun(own), overrideDays)
  // When the entry (or the gap) in force ends: in a gap, nothing but a window starting changes the bare answer.
  const entryEnds = answer.window?.end ?? scheduleAt(schedule, timeZone, at, {}, overrideDays).next_change_at
  let show: ScheduleTick['show'] = null
  let wake = false
  let missingLayout: string | null = null
  let missingScene: string | null = null
  if (answer.entry !== null) {
    const action = entryAt(schedule, answer)!.action
    if (action.type === 'screen_off') wake = action.wake_on_presence
    if (action.type === 'playlist' && answer.step !== null) {
      const step = action.steps[answer.step]!
      if (step.view === 'scene') {
        const scene = step.scene ?? ''
        if (sceneIds !== undefined && !sceneIds.includes(scene)) missingScene = scene
        else show = { view: SCENE_STEP_VIEW, layout: null, photo_feed: null, scene }
      } else if (step.view === 'custom' && !layoutIds.includes(step.layout ?? '')) {
        missingLayout = step.layout ?? ''
      } else {
        show = { view: step.view, layout: step.layout ?? null, photo_feed: step.photo_feed ?? null, scene: null }
      }
    }
  }
  return {
    tick: {
      schedule: schedule.id,
      override: answer.override === null ? null : schedule.overrides[answer.override]!.id,
      entry: answer.entry,
      window_start: iso(answer.window?.start ?? null),
      entry_ends_at: iso(entryEnds),
      kind: answer.kind,
      step: answer.step,
      wake_on_presence: wake,
      show,
    },
    nextAt: answer.next_change_at,
    missingLayout,
    missingScene,
  }
}

/**
 * Applies a tick to the state (docs/schedules-plan.md §2.3):
 * - A pause by hand ends when its time is up or a new window (or gap) begins;
 *   a night pause lasts until auto brightness ends it.
 * - Unpaused, a playlist step's view goes up (unless a share is on top), and a
 *   screen-off window turns the screen off as it begins.
 * - The window the schedule turned the screen off for turns it on again as it
 *   ends, paused or not, unless someone chose the screen in between.
 * The window's start is kept in the run, so a restart (or a reload) in the
 * middle of a window doesn't act on its edge again.
 */
export function applyScheduleTick(state: DisplayState, tick: ScheduleTick, now: Date): DisplayState {
  if (tick.schedule === null) return state.schedule === null ? state : { ...state, schedule: null }
  const previous = state.schedule?.id === tick.schedule ? state.schedule : null
  const sameWindow = previous !== null && previous.window_start === tick.window_start
  let run: ScheduleRun = {
    id: tick.schedule,
    override: tick.override,
    entry: tick.entry,
    window_start: tick.window_start,
    entry_ends_at: tick.entry_ends_at,
    kind: tick.kind,
    step: tick.step,
    photo_feed: null,
    scene: null,
    wake_on_presence: tick.wake_on_presence,
    anchor: sameWindow ? previous.anchor : null,
    paused_until: previous?.paused_until ?? null,
    paused_by: previous?.paused_by ?? null,
    screen_off: sameWindow ? previous.screen_off : false,
  }
  const pauseOver = run.paused_by === 'manual' && (!sameWindow || (run.paused_until !== null && now.getTime() >= Date.parse(run.paused_until)))
  if (pauseOver) run = { ...run, paused_until: null, paused_by: null }

  let next: DisplayState = { ...state }
  // The screen-off window the schedule turned the screen off for is over.
  if (previous?.screen_off === true && !sameWindow && next.screen === 'off') next = { ...next, screen: 'on' }

  if (run.paused_by === null) {
    if (tick.kind === 'screen_off' && !sameWindow && next.screen === 'on') {
      next = { ...next, screen: 'off' }
      run = { ...run, screen_off: true }
    }
    if (tick.kind === 'playlist' && tick.show !== null) {
      run = { ...run, photo_feed: tick.show.photo_feed, scene: tick.show.scene }
      if (next.shared === null) next = { ...next, view: tick.show.view, layout: tick.show.view === 'custom' ? tick.show.layout : next.layout }
    }
  }
  return { ...next, schedule: run }
}
