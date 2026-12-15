import type { Ref } from 'vue'
import type { DisplayState } from '../../shared/display'
import { applyScheduleTick, evaluateSchedule } from '../../shared/schedule-tick'
import type { OverrideDays, Schedule } from '../../shared/schedules'

/** The longest the wall waits before it looks at the clock again, so a clock that jumps (or a machine that slept) is caught within a minute. */
export const OFFLINE_SCHEDULE_MAX_WAIT_MS = 60_000

export interface ScheduleRunnerSources {
  /** Whether the wall runs its own schedule now: while the socket is not open. When it opens, the server's state takes over again. */
  active: () => boolean
  /** The schedule library the server last sent (the cache's until then). */
  schedules: () => readonly Schedule[]
  /** The display's time zone, or null before there are settings. */
  timeZone: () => string | null
  /** The ids of the custom layouts the wall knows. */
  layoutIds: () => readonly string[]
  /** The ids of the scenes the wall knows how to draw (the keys of the scene looks), or undefined when it has never been sent any: every scene is then taken to be there (PR P.10). */
  sceneIds?: () => readonly string[] | undefined
  /** The dates the server resolved for the running schedule's special-day overrides (PR P.9), or `{}`. */
  overrideDays?: () => OverrideDays
}

/**
 * Runs the display's schedule on the wall while the server is out of reach
 * (docs/schedules-plan.md §4.1, PR P.6). The state's `schedule` run says which
 * schedule the server was running; with that schedule in the cached library,
 * the wall works out the entry and step in force with the same code as the
 * server's runner (shared/schedule-tick.ts) and applies it to `state`, so the
 * playlist moves on and a screen-off window turns the screen off (black) and
 * on again. It sends nothing: the next state the server sends replaces what it
 * did. Without a run, or with a run whose schedule is not in the cache (an
 * entry from before P.6), it leaves the state alone.
 */
export function useScheduleRunner(state: Ref<DisplayState>, sources: ScheduleRunnerSources): { tick: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined

  function disarm() {
    clearTimeout(timer)
    timer = undefined
  }

  function tick() {
    disarm()
    if (!sources.active()) return
    const timeZone = sources.timeZone()
    const run = state.value.schedule
    if (timeZone === null || run === null) return
    const schedule = sources.schedules().find(candidate => candidate.id === run.id)
    if (schedule === undefined) return
    const at = new Date()
    let nextAt: Date | null = null
    try {
      const evaluated = evaluateSchedule(schedule, timeZone, at, run, sources.layoutIds(), sources.overrideDays?.() ?? {}, sources.sceneIds?.())
      nextAt = evaluated.nextAt
      const next = applyScheduleTick(state.value, evaluated.tick, at)
      if (JSON.stringify(next) !== JSON.stringify(state.value)) state.value = next
    } catch (error) {
      console.warn('[schedule] could not run the schedule offline:', error)
    }
    const wait = nextAt === null ? OFFLINE_SCHEDULE_MAX_WAIT_MS : Math.min(Math.max(nextAt.getTime() - Date.now(), 0), OFFLINE_SCHEDULE_MAX_WAIT_MS)
    timer = setTimeout(tick, wait)
  }

  // Taking over, handing back, a new library, settings or run: look again now. The state's own changes (its run's step, the view) don't restart it.
  watch([sources.active, sources.schedules, sources.timeZone, sources.layoutIds, () => sources.sceneIds?.(), () => sources.overrideDays?.(), () => state.value.schedule?.id ?? null], tick, { immediate: true })
  onScopeDispose(disarm)

  return { tick }
}
