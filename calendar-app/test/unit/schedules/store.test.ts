import { describe, expect, it, vi } from 'vitest'
import type { Schedule, ScheduleInput } from '../../../shared/schedules'
import { schedules } from '../../../server/db/schema'
import { ScheduleError } from '../../../server/schedules/errors'
import { createSchedulesService } from '../../../server/schedules/service'
import { createSchedule, deleteSchedule, duplicateSchedule, getSchedule, listSchedules, updateSchedule } from '../../../server/schedules/store'
import { migratedMemoryDb } from '../db/helpers'

// The schedule store against a migrated in-memory database, and the service
// that keeps the list.

const NOW = new Date('2026-10-28T12:00:00Z')
const LATER = new Date('2026-10-29T08:30:00Z')

function input(overrides: Partial<ScheduleInput> = {}): ScheduleInput {
  return {
    name: 'Weekdays',
    entries: [
      { days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '07:00', to: '09:00', action: { type: 'playlist', steps: [{ view: 'week', seconds: 60 }, { view: 'agenda', seconds: 30 }] } },
      { days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '22:00', to: '06:00', action: { type: 'screen_off', wake_on_presence: false } },
    ],
    overrides: [],
    ...overrides,
  }
}

describe('createSchedule and getSchedule', () => {
  it('stores a schedule under a slug of its name, as the wire format', () => {
    const { db } = migratedMemoryDb()
    const created = createSchedule(db, input(), NOW)

    expect(created).toEqual({ id: 'weekdays', ...input() })
    expect(getSchedule(db, 'weekdays')).toEqual(created)
    expect(getSchedule(db, 'nothing')).toBeUndefined()
  })

  it('numbers the id when the slug is taken by another name', () => {
    const { db } = migratedMemoryDb()
    createSchedule(db, input({ name: 'Week days' }), NOW)

    expect(createSchedule(db, input({ name: 'Week-days!' }), NOW).id).toBe('week-days-2')
  })

  it('refuses a name another schedule has, ignoring case', () => {
    const { db } = migratedMemoryDb()
    createSchedule(db, input(), NOW)

    expect(() => createSchedule(db, input({ name: 'WEEKDAYS' }), NOW)).toThrow(ScheduleError)
    expect(() => createSchedule(db, input({ name: 'weekdays' }), NOW)).toThrow('There is already a schedule called "weekdays"')
    expect(listSchedules(db)).toHaveLength(1)
  })

  it('stores the overrides as JSON in their order, and reads a row from before them as having none', () => {
    const { db } = migratedMemoryDb()
    const overrides: ScheduleInput['overrides'] = [
      { id: 'a', name: 'A', dates: { type: 'special_day', scene: 'birthday' }, mode: 'on_top', entries: [{ from: '07:00', to: '09:00', action: { type: 'screen_off', wake_on_presence: false } }] },
      { id: 'b', name: 'B', dates: { type: 'range', from: '2027-07-20', to: '2027-08-03' }, mode: 'replace_day', entries: [{ from: '00:00', to: '00:00', action: { type: 'playlist', steps: [{ view: 'week', seconds: 60 }] } }] },
    ]
    const created = createSchedule(db, input({ overrides }), NOW)

    expect(created.overrides).toEqual(overrides)
    expect(getSchedule(db, created.id)!.overrides).toEqual(overrides)
    expect(updateSchedule(db, created.id, input({ overrides: [overrides[1]!, overrides[0]!] }), LATER)!.overrides.map(item => item.id)).toEqual(['b', 'a'])
    db.insert(schedules).values({ id: 'old', name: 'Old', entries: '[]', createdAt: NOW, updatedAt: NOW }).run()
    expect(getSchedule(db, 'old')!.overrides).toEqual([])
  })

  it('backs the check with a unique index on the lower-cased name', () => {
    const { db } = migratedMemoryDb()
    createSchedule(db, input(), NOW)

    expect(() => db.insert(schedules).values({ id: 'other', name: 'weekdays', entries: '[]', createdAt: NOW, updatedAt: NOW }).run()).toThrow()
  })
})

describe('listSchedules', () => {
  it('lists by name, ignoring case', () => {
    const { db } = migratedMemoryDb()
    createSchedule(db, input({ name: 'hall' }), NOW)
    createSchedule(db, input({ name: 'Bedroom' }), NOW)
    createSchedule(db, input({ name: 'Kitchen' }), NOW)

    expect(listSchedules(db).map(schedule => schedule.name)).toEqual(['Bedroom', 'hall', 'Kitchen'])
  })

  it('skips a row that no longer parses, with a warning, and keeps the rest', () => {
    const { db } = migratedMemoryDb()
    createSchedule(db, input(), NOW)
    db.insert(schedules).values({ id: 'broken', name: 'Broken', entries: '[{"days":[]}]', createdAt: NOW, updatedAt: NOW }).run()
    db.insert(schedules).values({ id: 'garbled', name: 'Garbled', entries: 'not json', createdAt: NOW, updatedAt: NOW }).run()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    expect(listSchedules(db).map(schedule => schedule.id)).toEqual(['weekdays'])
    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[schedules] skipping "broken"'))
    expect(getSchedule(db, 'broken')).toBeUndefined()
    warn.mockRestore()
  })
})

describe('updateSchedule', () => {
  it('replaces what the editor sets, keeping the id', () => {
    const { db } = migratedMemoryDb()
    createSchedule(db, input(), NOW)
    const edited = input({ name: 'Week', entries: [] })

    const updated = updateSchedule(db, 'weekdays', edited, LATER)

    expect(updated).toEqual({ id: 'weekdays', ...edited })
    expect(getSchedule(db, 'weekdays')).toEqual(updated)
  })

  it('lets a schedule keep its own name, or change its case', () => {
    const { db } = migratedMemoryDb()
    createSchedule(db, input(), NOW)

    expect(updateSchedule(db, 'weekdays', input(), LATER)).not.toBeNull()
    expect(updateSchedule(db, 'weekdays', input({ name: 'WEEKDAYS' }), LATER)!.name).toBe('WEEKDAYS')
  })

  it('refuses another schedule\'s name', () => {
    const { db } = migratedMemoryDb()
    createSchedule(db, input(), NOW)
    createSchedule(db, input({ name: 'Hall' }), NOW)

    expect(() => updateSchedule(db, 'hall', input({ name: 'weekdays' }), LATER)).toThrow(ScheduleError)
    expect(getSchedule(db, 'hall')!.name).toBe('Hall')
  })

  it('is null for an unknown schedule', () => {
    const { db } = migratedMemoryDb()

    expect(updateSchedule(db, 'nothing', input(), LATER)).toBeNull()
  })
})

describe('duplicateSchedule', () => {
  it('copies it as "Copy of …" with a new id', () => {
    const { db } = migratedMemoryDb()
    createSchedule(db, input(), NOW)

    const copy = duplicateSchedule(db, 'weekdays', LATER)!

    expect(copy).toEqual({ id: 'copy-of-weekdays', ...input({ name: 'Copy of Weekdays' }) })
    expect(listSchedules(db)).toHaveLength(2)
  })

  it('numbers a copy of a copy that would clash, and stays within the name limit', () => {
    const { db } = migratedMemoryDb()
    createSchedule(db, input(), NOW)
    duplicateSchedule(db, 'weekdays', LATER)

    expect(duplicateSchedule(db, 'weekdays', LATER)!.name).toBe('Copy of Weekdays 2')

    const long = createSchedule(db, input({ name: 'x'.repeat(60) }), NOW)
    const longCopy = duplicateSchedule(db, long.id, LATER)!
    expect(longCopy.name).toHaveLength(60)
    expect(duplicateSchedule(db, long.id, LATER)!.name).toHaveLength(60)
  })

  it('is null for an unknown schedule', () => {
    const { db } = migratedMemoryDb()

    expect(duplicateSchedule(db, 'nothing', LATER)).toBeNull()
  })
})

describe('deleteSchedule', () => {
  it('removes it, and says whether there was one', () => {
    const { db } = migratedMemoryDb()
    createSchedule(db, input(), NOW)

    expect(deleteSchedule(db, 'weekdays')).toBe(true)
    expect(listSchedules(db)).toEqual([])
    expect(deleteSchedule(db, 'weekdays')).toBe(false)
  })
})

describe('createSchedulesService', () => {
  const schedule = (id: string): Schedule => ({ id, ...input({ name: id }) })

  it('starts with the stored schedules, silently', () => {
    const onChange = vi.fn()
    const service = createSchedulesService({ load: () => [schedule('a')], onChange })

    expect(service.get()).toEqual([])
    service.start()

    expect(service.get()).toEqual([schedule('a')])
    expect(onChange).not.toHaveBeenCalled()
  })

  it('calls onChange with the whole list when a write changes it, and not when it did not', () => {
    let stored = [schedule('a')]
    const onChange = vi.fn()
    const service = createSchedulesService({ load: () => stored, onChange })
    service.start()

    service.changed()
    expect(onChange).not.toHaveBeenCalled()

    stored = [schedule('a'), schedule('b')]
    service.changed()
    expect(onChange).toHaveBeenCalledExactlyOnceWith([schedule('a'), schedule('b')])
  })

  it('keeps the last good list when reading fails, and never throws', () => {
    let fail = false
    const warn = vi.fn()
    const onChange = vi.fn()
    const service = createSchedulesService({ load: () => { if (fail) throw new Error('disk gone'); return [schedule('a')] }, onChange, log: { warn, error: vi.fn() } })
    service.start()

    fail = true
    expect(() => service.changed()).not.toThrow()
    expect(service.get()).toEqual([schedule('a')])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('disk gone'))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('logs a subscriber that throws, without throwing', () => {
    let stored: Schedule[] = []
    const error = vi.fn()
    const service = createSchedulesService({ load: () => stored, onChange: () => { throw new Error('boom') }, log: { warn: vi.fn(), error } })
    service.start()

    stored = [schedule('a')]
    expect(() => service.changed()).not.toThrow()
    expect(error).toHaveBeenCalledWith(expect.stringContaining('boom'))
  })
})
