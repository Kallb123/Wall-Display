import { nextStepAnchor, scheduleAt } from '../../shared/schedules'
import type { Schedule, ScheduleAnchor, ScheduleRun as EvaluatorRun } from '../../shared/schedules'
import type { DisplayState, ScheduleRun } from '../../shared/display'
import type { ScheduleTick } from './commands'
import { MAX_TIMER_MS } from './service'
import type { DisplayControl } from './service'

// Runs each display's library schedule (docs/schedules-plan.md §3, PR P.3).
// For a display it asks `scheduleAt` (shared/schedules.ts, the same evaluator
// the wall uses offline) what is in force now, hands the answer to the control
// as a `schedule_tick`, and sets one timer for the next change. The reducer
// (commands.ts) holds the rules about the wall, the pause and the screen; this
// only says what the clock says. A late or early timer, a clock jump, a
// restart, an edited schedule or a changed choice all just tick again, so there
// is nothing to catch up. Everything it touches is injected, so a test uses
// fake timers and a fake or real control.

export interface ScheduleRunnerOptions {
  /** Each display, and the id of the library schedule it runs (its `schedule` preference), or null. Asked at every tick: the settings page changes it. */
  displays: () => readonly { id: string, schedule: string | null }[]
  /** The library. Asked at every tick. */
  schedules: () => readonly Schedule[]
  /** The ids of the custom layouts there are now. A step that names another is not shown, with a warning. */
  layoutIds: () => readonly string[]
  timeZone: string
  control: Pick<DisplayControl, 'getState' | 'applyCommand'>
  /** For tests. Default: the real time. */
  now?: () => Date
  /** For tests. Default: the console. */
  log?: Pick<Console, 'info' | 'warn' | 'error'>
}

export interface ScheduleRunner {
  /** Works the display's schedule out again now, and re-arms its timer. Never throws. */
  tick: (displayId: string) => void
  /** Ticks every display, as after a change to the library or the settings. */
  tickAll: () => void
  /** The anchor that moves the display's playlist on to its next step now, or null when there is no playlist of two or more steps in force. */
  nextStepAnchor: (displayId: string) => { window_start: string, at: string } | null
  /** Cancels every timer. Nothing more is applied. */
  stop: () => void
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The parts of the state's run the evaluator reads. */
function evaluatorRun(run: ScheduleRun | null): EvaluatorRun {
  if (run === null) return {}
  const anchor: ScheduleAnchor | null = run.anchor === null ? null : { window_start: new Date(run.anchor.window_start), at: new Date(run.anchor.at) }
  return { anchor, paused_until: run.paused_until === null ? null : new Date(run.paused_until) }
}

const iso = (date: Date | null) => date === null ? null : date.toISOString()

export function createScheduleRunner(options: ScheduleRunnerOptions): ScheduleRunner {
  const { displays, schedules, layoutIds, timeZone, control, now = () => new Date(), log = console } = options
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  // What was last warned about, per display, so a missing schedule or layout is said once and not at every tick.
  const warned = new Map<string, string>()
  let stopped = false

  function warnOnce(displayId: string, message: string): void {
    if (warned.get(displayId) === message) return
    warned.set(displayId, message)
    log.warn(`[schedule] ${displayId}: ${message}`)
  }

  function scheduleOf(displayId: string): { chosen: string | null, schedule: Schedule | undefined } {
    const chosen = displays().find(display => display.id === displayId)?.schedule ?? null
    return { chosen, schedule: chosen === null ? undefined : schedules().find(candidate => candidate.id === chosen) }
  }

  /** What the clock says for the display, as the tick the control applies, and when to look again. */
  function evaluate(displayId: string, state: DisplayState, at: Date): { tick: ScheduleTick, nextAt: Date | null } {
    const { chosen, schedule } = scheduleOf(displayId)
    if (schedule === undefined) {
      if (chosen !== null) warnOnce(displayId, `runs schedule "${chosen}", which is not in the library, so it runs none`)
      return { tick: { schedule: null, entry: null, window_start: null, entry_ends_at: null, kind: null, step: null, wake_on_presence: false, show: null }, nextAt: null }
    }
    const run = state.schedule?.id === schedule.id ? state.schedule : null
    const answer = scheduleAt(schedule, timeZone, at, evaluatorRun(run))
    // When the entry (or the gap) in force ends: in a gap, nothing but a window starting changes the bare answer.
    const entryEnds = answer.window?.end ?? scheduleAt(schedule, timeZone, at).next_change_at
    let show: ScheduleTick['show'] = null
    let wake = false
    if (answer.entry !== null) {
      const action = schedule.entries[answer.entry]!.action
      if (action.type === 'screen_off') wake = action.wake_on_presence
      if (action.type === 'playlist' && answer.step !== null) {
        const step = action.steps[answer.step]!
        if (step.view === 'custom' && !layoutIds().includes(step.layout ?? '')) {
          warnOnce(displayId, `${schedule.name} shows layout "${step.layout}", which does not exist, so that step is skipped`)
        } else {
          show = { view: step.view, layout: step.layout ?? null, photo_feed: step.photo_feed ?? null }
        }
      }
    }
    return {
      tick: {
        schedule: schedule.id,
        entry: answer.entry,
        window_start: iso(answer.window?.start ?? null),
        entry_ends_at: iso(entryEnds),
        kind: answer.kind,
        step: answer.step,
        wake_on_presence: wake,
        show,
      },
      nextAt: answer.next_change_at,
    }
  }

  /** Logs a window starting or ending, and a change of schedule. Steps within a window are not logged. */
  function logChange(displayId: string, before: ScheduleRun | null, after: ScheduleRun | null): void {
    if (before?.id === after?.id && before?.window_start === after?.window_start) return
    const schedule = after === null ? undefined : schedules().find(candidate => candidate.id === after.id)
    if (after === null || schedule === undefined) {
      if (before !== null) log.info(`[schedule] ${displayId}: runs no schedule`)
      return
    }
    if (after.entry === null) {
      log.info(`[schedule] ${displayId}: ${schedule.name}: no entry is in force`)
      return
    }
    const entry = schedule.entries[after.entry]!
    const what = entry.action.type === 'screen_off' ? 'the screen goes off' : `the wall shows ${entry.action.steps.map(step => step.view === 'custom' ? `layout ${step.layout}` : step.view).join(', then ')}`
    log.info(`[schedule] ${displayId}: ${schedule.name} (${entry.from}–${entry.to}) starts: ${what}${after.paused_by === null ? '' : ' (paused)'}`)
  }

  function arm(displayId: string, nextAt: Date | null): void {
    clearTimeout(timers.get(displayId))
    timers.delete(displayId)
    if (stopped) return
    const wait = nextAt === null ? MAX_TIMER_MS : Math.min(Math.max(nextAt.getTime() - now().getTime(), 0), MAX_TIMER_MS)
    timers.set(displayId, setTimeout(() => {
      timers.delete(displayId)
      if (!stopped) tick(displayId)
    }, wait))
  }

  function tick(displayId: string): void {
    if (stopped) return
    let nextAt: Date | null = null
    try {
      const at = now()
      const before = control.getState(displayId)
      const evaluated = evaluate(displayId, before, at)
      nextAt = evaluated.nextAt
      if (evaluated.tick.schedule !== null || before.schedule !== null) {
        const after = control.applyCommand(displayId, { type: 'schedule_tick', tick: evaluated.tick })
        logChange(displayId, before.schedule, after.schedule)
      }
    } catch (error) {
      log.error(`[schedule] ${displayId}: could not apply the schedule: ${describe(error)}`)
    }
    // With nothing ahead (or after an error) it only looks again later.
    arm(displayId, nextAt)
  }

  function tickAll(): void {
    for (const { id } of displays()) tick(id)
  }

  tickAll()

  return {
    tick,
    tickAll,
    nextStepAnchor(displayId) {
      const { schedule } = scheduleOf(displayId)
      if (schedule === undefined) return null
      const state = control.getState(displayId)
      const anchor = nextStepAnchor(schedule, timeZone, now(), evaluatorRun(state.schedule?.id === schedule.id ? state.schedule : null))
      return anchor === null ? null : { window_start: anchor.window_start.toISOString(), at: anchor.at.toISOString() }
    },
    stop() {
      stopped = true
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
    },
  }
}
