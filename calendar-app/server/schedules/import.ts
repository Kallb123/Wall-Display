import { eq } from 'drizzle-orm'
import { entryOverlaps, MAX_ENTRIES, MAX_SCHEDULE_NAME, MAX_STEP_SECONDS, MIN_STEP_SECONDS, scheduleInputSchema } from '../../shared/schedules'
import type { Schedule, ScheduleEntry, ScheduleInput } from '../../shared/schedules'
import { minutesOf } from '../../shared/schedule-windows'
import type { DisplayConfig } from '../config/schema'
import type { Db } from '../db/client'
import { scheduleImports } from '../db/schema'
import { createSchedule, listSchedules } from './store'

// The one-time copy of a display's `schedules:` from config.yaml into the
// library (docs/schedules-plan.md §3, PR P.2). Every rule of every schedule
// becomes an entry with a one-step playlist that lasts the whole window, in
// config order. The library refuses entries that overlap, which the YAML
// allowed, so a rule that overlaps one already kept is left out with a
// warning. It runs once per display (`schedule_imports` remembers), so editing
// the YAML later imports nothing more.
//
// Once a display's schedules are in the library the key has done its job, so
// `withoutDisplaySchedules` takes it out of the stored config (issue 207). The
// copy comes first, from the parsed config, and a display copied before just
// has the key removed.

/** What a display's YAML schedules become: the schedule to store, and a line for each rule left out. Null for a display with no YAML schedules. */
export function scheduleFromConfig(display: Pick<DisplayConfig, 'name' | 'schedules'>): { input: ScheduleInput, dropped: string[] } | null {
  if (display.schedules.length === 0) return null
  const entries: ScheduleEntry[] = []
  const dropped: string[] = []
  for (const schedule of display.schedules) {
    schedule.rules.forEach((rule, index) => {
      const what = `schedule "${schedule.id}" rule ${index + 1} (${rule.view} ${rule.from}–${rule.to})`
      if (entries.length >= MAX_ENTRIES) {
        dropped.push(`${what}: a schedule holds at most ${MAX_ENTRIES} entries`)
        return
      }
      const from = minutesOf(rule.from)
      const to = minutesOf(rule.to)
      let minutes = to.hour * 60 + to.minute - (from.hour * 60 + from.minute)
      if (minutes <= 0) minutes += 24 * 60
      const entry: ScheduleEntry = {
        days: [...rule.days],
        from: rule.from,
        to: rule.to,
        action: {
          type: 'playlist',
          steps: [{
            view: rule.view,
            ...(rule.layout !== undefined && { layout: rule.layout }),
            ...(rule.photo_feed !== undefined && { photo_feed: rule.photo_feed }),
            seconds: Math.min(Math.max(minutes * 60, MIN_STEP_SECONDS), MAX_STEP_SECONDS),
          }],
        },
      }
      const clash = entryOverlaps([...entries, entry]).find(overlap => overlap.second === entries.length)
      if (clash) {
        dropped.push(`${what}: it overlaps an earlier rule on ${clash.day}, and library entries may not overlap`)
        return
      }
      entries.push(entry)
    })
  }
  return { input: { name: importedName(display.name), entries, overrides: [] }, dropped }
}

function importedName(displayName: string): string {
  const suffix = ' (from config)'
  return `${displayName.slice(0, MAX_SCHEDULE_NAME - suffix.length).trim()}${suffix}`
}

/** `name`, or `name 2`, `name 3`… until no schedule has it (ignoring case), cut to fit. */
function freeName(name: string, taken: ReadonlySet<string>): string {
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${name.slice(0, MAX_SCHEDULE_NAME - ` ${n}`.length).trim()} ${n}`
    if (!taken.has(candidate.toLowerCase())) return candidate
  }
}

export interface ImportConfigSchedulesOptions {
  db: Db
  displays: readonly Pick<DisplayConfig, 'id' | 'name' | 'schedules'>[]
  /** Makes the imported schedule the one the display runs (a saved preference). */
  choose: (displayId: string, scheduleId: string) => void
  now: Date
  log?: Pick<Console, 'info' | 'warn'>
}

/** Imports the YAML schedules of every display not imported before, and returns the schedules made. Never throws for one display's problem: it logs and moves on. */
export function importConfigSchedules(options: ImportConfigSchedulesOptions): Schedule[] {
  const { db, displays, choose, now, log = console } = options
  const made: Schedule[] = []
  for (const display of displays) {
    if (display.schedules.length === 0) continue
    // Copied before: nothing to do, and no warning. The key is removed from the stored config by the caller.
    if (db.select({ id: scheduleImports.displayId }).from(scheduleImports).where(eq(scheduleImports.displayId, display.id)).get()) continue
    try {
      const converted = scheduleFromConfig(display)!
      for (const line of converted.dropped) log.warn(`[schedules] ${display.id}: left out ${line}`)
      let scheduleId: string | null = null
      if (converted.input.entries.length > 0) {
        const taken = new Set(listSchedules(db).map(schedule => schedule.name.toLowerCase()))
        const input = scheduleInputSchema.parse({ ...converted.input, name: freeName(converted.input.name, taken) })
        const schedule = createSchedule(db, input, now)
        made.push(schedule)
        scheduleId = schedule.id
      }
      db.insert(scheduleImports).values({ displayId: display.id, scheduleId, importedAt: now }).run()
      if (scheduleId !== null) {
        choose(display.id, scheduleId)
        log.info(`[schedules] ${display.id}: copied the "schedules" from config.yaml into the library as "${made.at(-1)!.name}"`)
      }
    } catch (error) {
      log.warn(`[schedules] ${display.id}: could not copy the "schedules" from config.yaml: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return made
}

/** One display entry of the stored config that had a `schedules` key. */
export interface RemovedDisplaySchedules {
  display_id: string | null
  /** How many YAML schedules the key held, 0 when it was not a list. */
  count: number
}

/**
 * The stored config's `displays` section without the `schedules` key on any
 * display, which the library replaced. Pure: `raw` is not changed. `removed`
 * lists what was dropped, so the caller can log it and knows to write only when
 * there is something to write.
 */
export function withoutDisplaySchedules<T extends { displays?: unknown }>(raw: T): { raw: T, removed: RemovedDisplaySchedules[] } {
  if (!Array.isArray(raw.displays)) return { raw, removed: [] }
  const removed: RemovedDisplaySchedules[] = []
  const displays = raw.displays.map((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null || !('schedules' in entry)) return entry
    const { schedules, ...rest } = entry as Record<string, unknown>
    const id = (rest as { id?: unknown }).id
    removed.push({ display_id: typeof id === 'string' ? id : null, count: Array.isArray(schedules) ? schedules.length : 0 })
    return rest
  })
  return removed.length === 0 ? { raw, removed } : { raw: { ...raw, displays }, removed }
}
