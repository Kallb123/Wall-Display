import { asc, eq, sql } from 'drizzle-orm'
import { MAX_SCHEDULE_NAME, scheduleSchema } from '../../shared/schedules'
import type { Schedule, ScheduleInput } from '../../shared/schedules'
import type { Db } from '../db/client'
import { schedules } from '../db/schema'
import type { ScheduleRow } from '../db/schema'
import { slugFor } from '../special-days/rows'
import { ScheduleError } from './errors'

// Reads and writes the shared library of schedules (PR P.2). Like the layout
// store, it only stores: the editors send whole schedules, and what the wall
// does with one is worked out in shared/schedules.ts.

/** A row as the wire format, or null if what it holds no longer parses. */
function toSchedule(row: ScheduleRow): Schedule | null {
  try {
    const parsed = scheduleSchema.safeParse({
      id: row.id,
      name: row.name,
      entries: JSON.parse(row.entries),
      overrides: JSON.parse(row.overrides),
    })
    if (parsed.success) return parsed.data
    console.warn(`[schedules] skipping "${row.id}": ${parsed.error.issues[0]!.path.join('.')} ${parsed.error.issues[0]!.message}`)
  } catch (error) {
    console.warn(`[schedules] skipping "${row.id}": ${error instanceof Error ? error.message : String(error)}`)
  }
  return null
}

const present = (schedule: Schedule | null): schedule is Schedule => schedule !== null

/** Every schedule, by name. A stored row that no longer parses is left out with a warning. */
export function listSchedules(db: Db): Schedule[] {
  return db.select().from(schedules).orderBy(sql`lower(${schedules.name})`, asc(schedules.id)).all().map(toSchedule).filter(present)
}

export function getSchedule(db: Db, id: string): Schedule | undefined {
  const row = db.select().from(schedules).where(eq(schedules.id, id)).get()
  return (row && toSchedule(row)) ?? undefined
}

/** Refuses a name that another schedule already has, ignoring case, because Home Assistant's select uses the names as its options. */
function checkNameFree(db: Pick<Db, 'select'>, name: string, exceptId: string | null): void {
  const clash = db.select({ id: schedules.id }).from(schedules).where(sql`lower(${schedules.name}) = ${name.toLowerCase()}`).all()
  if (clash.some(row => row.id !== exceptId)) throw new ScheduleError(`There is already a schedule called "${name}"`)
}

/** Stores a new schedule under a slug of its name, and returns it. Throws `ScheduleError` (409) if the name is taken. */
export function createSchedule(db: Db, input: ScheduleInput, now: Date): Schedule {
  return db.transaction((tx) => {
    checkNameFree(tx, input.name, null)
    const taken = new Set(tx.select({ id: schedules.id }).from(schedules).all().map(row => row.id))
    const row = tx.insert(schedules).values({
      id: slugFor(input.name, taken, 'schedule'),
      name: input.name,
      entries: JSON.stringify(input.entries),
      overrides: JSON.stringify(input.overrides),
      createdAt: now,
      updatedAt: now,
    }).returning().get()
    return toSchedule(row)!
  })
}

/** Replaces everything the editor sets, keeping the id. Null if there is no such schedule. Throws `ScheduleError` (409) if the name is taken. */
export function updateSchedule(db: Db, id: string, input: ScheduleInput, now: Date): Schedule | null {
  return db.transaction((tx) => {
    if (!tx.select({ id: schedules.id }).from(schedules).where(eq(schedules.id, id)).get()) return null
    checkNameFree(tx, input.name, id)
    const row = tx.update(schedules).set({
      name: input.name,
      entries: JSON.stringify(input.entries),
      overrides: JSON.stringify(input.overrides),
      updatedAt: now,
    }).where(eq(schedules.id, id)).returning().get()
    return row ? toSchedule(row) : null
  })
}

/** "Copy of <name>", then "Copy of <name> 2" and so on until no schedule has it, cut to the longest name allowed. */
function copyName(name: string, taken: ReadonlySet<string>): string {
  const fit = (text: string) => text.slice(0, MAX_SCHEDULE_NAME).trim()
  for (let n = 1; ; n++) {
    const candidate = fit(n === 1 ? `Copy of ${name}` : `${fit(`Copy of ${name}`).slice(0, MAX_SCHEDULE_NAME - ` ${n}`.length).trim()} ${n}`)
    if (!taken.has(candidate.toLowerCase())) return candidate
  }
}

/** An independent copy under the name "Copy of …". Null if there is no such schedule. */
export function duplicateSchedule(db: Db, id: string, now: Date): Schedule | null {
  return db.transaction((tx) => {
    const row = tx.select().from(schedules).where(eq(schedules.id, id)).get()
    if (!row) return null
    const all = tx.select({ id: schedules.id, name: schedules.name }).from(schedules).all()
    const name = copyName(row.name, new Set(all.map(other => other.name.toLowerCase())))
    const copy = tx.insert(schedules).values({ ...row, id: slugFor(name, new Set(all.map(other => other.id)), 'schedule'), name, createdAt: now, updatedAt: now }).returning().get()
    return toSchedule(copy)
  })
}

/** Deletes a schedule. False if there was none. */
export function deleteSchedule(db: Db, id: string): boolean {
  return db.delete(schedules).where(eq(schedules.id, id)).returning({ id: schedules.id }).all().length > 0
}
