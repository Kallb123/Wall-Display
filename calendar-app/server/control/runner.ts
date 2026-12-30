import { entryAt, nextStepAnchor } from '../../shared/schedules'
import type { OverrideDays, Schedule } from '../../shared/schedules'
import { evaluateSchedule, evaluatorRun, NO_SCHEDULE_TICK } from '../../shared/schedule-tick'
import type { ScheduleTick } from '../../shared/schedule-tick'
import type { DisplayState, ScheduleRun } from '../../shared/display'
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
  /** The ids of the special day scenes there are now. A scene step that names another shows nothing, with a warning (PR P.10). Default: every scene exists. */
  sceneIds?: () => readonly string[]
  /** The dates each special-day override of a schedule covers from now (`useOverrideDays`). Asked at every tick. Default: none. */
  overrideDays?: (schedule: Schedule) => OverrideDays
  /** A function is asked at every tick, so a time zone saved on the settings page applies at once. */
  timeZone: string | (() => string)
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

/** The index of the override with this id in the schedule, or null. */
function overrideIndex(schedule: Schedule, id: string | null): number | null {
  if (id === null) return null
  const index = schedule.overrides.findIndex(candidate => candidate.id === id)
  return index === -1 ? null : index
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Whether two runs are in the same window of the same schedule. */
function isSameWindow(before: ScheduleRun | null, after: ScheduleRun | null): boolean {
  return before?.id === after?.id && before?.window_start === after?.window_start && before?.override === after?.override
}

/** What an entry does to the wall, for the log: `the screen goes off`, `the wall shows month, then layout kitchen`. */
function actionLabel(action: Schedule['entries'][number]['action']): string {
  if (action.type === 'screen_off') return 'the screen goes off'
  const steps = action.steps.map((step) => {
    if (step.view === 'custom') return `layout ${step.layout}`
    return step.view === 'scene' ? `scene ${step.scene}` : step.view
  })
  return `the wall shows ${steps.join(', then ')}`
}

export function createScheduleRunner(options: ScheduleRunnerOptions): ScheduleRunner {
  const { displays, schedules, layoutIds, sceneIds, overrideDays = () => ({}), timeZone, control, now = () => new Date(), log = console } = options
  const zone = typeof timeZone === 'function' ? timeZone : () => timeZone
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  // What was last warned about, per display, so a missing schedule or layout is said once and not at every tick.
  const warned = new Map<string, string>()
  let stopped = false

  function warnOnce(displayId: string, message: string): void {
    if (warned.get(displayId) === message) return
    warned.set(displayId, message)
    log.warn(`[schedule] ${displayId}: ${message}`)
  }

  /** The schedule the display runs: the one the remote asked for until a time (`schedule_until`), if it is in the library, else the display's own. */
  function scheduleOf(displayId: string, state: DisplayState): { chosen: string | null, schedule: Schedule | undefined } {
    const until = state.schedule_until
    if (until !== null && schedules().some(candidate => candidate.id === until.schedule)) return { chosen: until.schedule, schedule: schedules().find(candidate => candidate.id === until.schedule) }
    const chosen = displays().find(display => display.id === displayId)?.schedule ?? null
    return { chosen, schedule: chosen === null ? undefined : schedules().find(candidate => candidate.id === chosen) }
  }

  /** What the clock says for the display, as the tick the control applies, and when to look again. */
  function evaluate(displayId: string, state: DisplayState, at: Date): { tick: ScheduleTick, nextAt: Date | null } {
    const { chosen, schedule } = scheduleOf(displayId, state)
    if (schedule === undefined) {
      if (chosen !== null) warnOnce(displayId, `runs schedule "${chosen}", which is not in the library, so it runs none`)
      return { tick: NO_SCHEDULE_TICK, nextAt: null }
    }
    const evaluated = evaluateSchedule(schedule, zone(), at, state.schedule, layoutIds(), overrideDays(schedule), sceneIds?.())
    if (evaluated.missingLayout !== null) warnOnce(displayId, `${schedule.name} shows layout "${evaluated.missingLayout}", which does not exist, so that step is skipped`)
    if (evaluated.missingScene !== null) warnOnce(displayId, `${schedule.name} shows scene "${evaluated.missingScene}", which does not exist, so that step shows nothing`)
    // The remote's "until" ends then, and the display goes back to its own schedule.
    const untilAt = state.schedule_until !== null && schedule.id === state.schedule_until.schedule ? new Date(state.schedule_until.until) : null
    const nextAt = untilAt !== null && (evaluated.nextAt === null || untilAt < evaluated.nextAt) ? untilAt : evaluated.nextAt
    return { tick: evaluated.tick, nextAt }
  }

  /** Logs a window starting or ending, and a change of schedule. Steps within a window are not logged. */
  function logChange(displayId: string, before: ScheduleRun | null, after: ScheduleRun | null): void {
    if (isSameWindow(before, after)) return
    const schedule = after === null ? undefined : schedules().find(candidate => candidate.id === after.id)
    if (after === null || schedule === undefined) {
      if (before !== null) log.info(`[schedule] ${displayId}: runs no schedule`)
      return
    }
    if (after.entry === null) {
      log.info(`[schedule] ${displayId}: ${schedule.name}: no entry is in force`)
      return
    }
    const entry = entryAt(schedule, { entry: after.entry, override: overrideIndex(schedule, after.override) })
    if (entry === null) return
    const override = after.override === null ? undefined : schedule.overrides.find(candidate => candidate.id === after.override)
    const whose = override ? `${override.name}: ` : ''
    log.info(`[schedule] ${displayId}: ${schedule.name} (${whose}${entry.from}–${entry.to}) starts: ${actionLabel(entry.action)}${after.paused_by === null ? '' : ' (paused)'}`)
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
      const state = control.getState(displayId)
      const { schedule } = scheduleOf(displayId, state)
      if (schedule === undefined) return null
      const anchor = nextStepAnchor(schedule, zone(), now(), evaluatorRun(state.schedule?.id === schedule.id ? state.schedule : null), overrideDays(schedule))
      return anchor === null ? null : { window_start: anchor.window_start.toISOString(), at: anchor.at.toISOString() }
    },
    stop() {
      stopped = true
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
    },
  }
}
