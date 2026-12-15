import { describe, expect, it, vi } from 'vitest'
import { OVERRIDE_DAYS_AHEAD } from '../../../shared/schedules'
import type { Override, Schedule } from '../../../shared/schedules'
import type { SpecialDay } from '../../../shared/special-days'
import { overrideDaysOf, overrideDaysOfLibrary, specialDayDatesBetween } from '../../../server/schedules/overrideDays'

// Which dates the special-day overrides cover (docs/schedules-plan.md §2.2): the
// server works them out from the special days and sends them with the schedule.

const TZ = 'Europe/London'
/** Tue 15 Dec 2026, midday. */
const NOW = new Date('2026-12-15T12:00:00Z')

function day(over: Partial<SpecialDay> & Pick<SpecialDay, 'id' | 'month' | 'day'>): SpecialDay {
  return {
    name: over.id, year: null, repeat: 'yearly', scene_id: null, who: null, person_id: null, since_year: null, lead: null, lead_days: null, tile_art: null, takeover: null,
    takeover_lead: null, takeover_lead_days: null, full_art: null, full_art_portrait: null, backdrop_art: null, backdrop_art_portrait: null, greeting: null, palette: null,
    extra_art: null, extra_art_portrait: null, updated_at: '2026-01-01T00:00:00.000Z', ...over,
  }
}

const entry = { from: '00:00', to: '00:00', action: { type: 'screen_off' as const, wake_on_presence: false } }
function override(id: string, dates: Override['dates']): Override {
  return { id, name: id, dates, mode: 'replace_day', entries: [entry] }
}
function schedule(...overrides: Override[]): Pick<Schedule, 'overrides'> {
  return { overrides }
}

const CHRISTMAS = day({ id: 'christmas', month: 12, day: 25 })
const ISLA = day({ id: 'isla', month: 3, day: 3, scene_id: 'birthday' })
const BEN = day({ id: 'ben', month: 3, day: 10, scene_id: 'birthday' })
const LEAP = day({ id: 'leap', month: 2, day: 29 })

describe('specialDayDatesBetween', () => {
  it('has a yearly day on each of its dates in the range, and none outside it', () => {
    expect(specialDayDatesBetween(CHRISTMAS, '2026-12-13', '2028-01-19')).toEqual(['2026-12-25', '2027-12-25'])
    expect(specialDayDatesBetween(CHRISTMAS, '2026-12-26', '2027-12-24')).toEqual([])
  })

  it('includes both ends of the range', () => {
    expect(specialDayDatesBetween(CHRISTMAS, '2026-12-25', '2026-12-25')).toEqual(['2026-12-25'])
  })

  it('has a one-off day only in its own year', () => {
    const once = day({ id: 'party', month: 6, day: 12, year: 2027, repeat: 'once' })

    expect(specialDayDatesBetween(once, '2026-12-13', '2028-01-19')).toEqual(['2027-06-12'])
    expect(specialDayDatesBetween(once, '2028-01-01', '2029-01-01')).toEqual([])
  })

  it('keeps 29 February on the 28th in a year without one, and on the 29th in a leap year', () => {
    expect(specialDayDatesBetween(LEAP, '2027-01-01', '2028-12-31')).toEqual(['2027-02-28', '2028-02-29'])
  })

  it('leaves out the years up to and including since_year', () => {
    const born = day({ id: 'born', month: 12, day: 25, since_year: 2027 })

    expect(specialDayDatesBetween(born, '2026-12-13', '2028-12-31')).toEqual(['2028-12-25'])
  })
})

describe('overrideDaysOf', () => {
  it('lists the dates of the special day an override names, from two days ago to 400 days ahead', () => {
    const days = overrideDaysOf(schedule(override('xmas', { type: 'special_day', special_day: 'christmas' })), [CHRISTMAS, ISLA], TZ, NOW)

    expect(days).toEqual({ xmas: ['2026-12-25', '2027-12-25'] })
  })

  it('starts two days back, so an entry that began yesterday is still known', () => {
    const near = day({ id: 'near', month: 12, day: 13 })

    expect(overrideDaysOf(schedule(override('near', { type: 'special_day', special_day: 'near' })), [near], TZ, NOW)).toEqual({ near: ['2026-12-13', '2027-12-13'] })
    expect(overrideDaysOf(schedule(override('near', { type: 'special_day', special_day: 'near' })), [day({ id: 'near', month: 12, day: 12 })], TZ, NOW)).toEqual({ near: ['2027-12-12'] })
  })

  it('stops 400 days ahead', () => {
    const last = day({ id: 'last', month: 1, day: 19 })
    const after = day({ id: 'after', month: 1, day: 20 })

    expect(OVERRIDE_DAYS_AHEAD).toBe(400)
    // 15 Dec 2026 + 400 days is 19 Jan 2028.
    expect(overrideDaysOf(schedule(override('a', { type: 'special_day', special_day: 'last' })), [last], TZ, NOW).a).toEqual(['2027-01-19', '2028-01-19'])
    expect(overrideDaysOf(schedule(override('a', { type: 'special_day', special_day: 'after' })), [after], TZ, NOW).a).toEqual(['2027-01-20'])
  })

  it('merges the days of every special day that uses a scene, in date order', () => {
    const days = overrideDaysOf(schedule(override('birthdays', { type: 'special_day', scene: 'birthday' })), [CHRISTMAS, BEN, ISLA], TZ, NOW)

    expect(days).toEqual({ birthdays: ['2027-03-03', '2027-03-10'] })
  })

  it('has no dates for a special day or scene that is not there (an override whose day was deleted)', () => {
    expect(overrideDaysOf(schedule(override('gone', { type: 'special_day', special_day: 'nope' }), override('none', { type: 'special_day', scene: 'nope' })), [CHRISTMAS], TZ, NOW)).toEqual({ gone: [], none: [] })
  })

  it('works 29 February out in a year without one: the 28th', () => {
    const days = overrideDaysOf(schedule(override('leap', { type: 'special_day', special_day: 'leap' })), [LEAP], TZ, NOW)

    expect(days.leap).toEqual(['2027-02-28', '2028-02-29'].filter(date => date <= '2028-01-19'))
  })

  it('counts today in the display time zone, not the process\'s', () => {
    const eve = day({ id: 'eve', month: 12, day: 13 })
    // 11:30 UTC is 12:30 on the 15th in London (the 13th is two days back), but 00:30 on the 16th in Auckland.
    const days = overrideDaysOf(schedule(override('eve', { type: 'special_day', special_day: 'eve' })), [eve], 'Pacific/Auckland', new Date('2026-12-15T11:30:00Z'))

    // So in Auckland the 14th is two days back, and the 13th is out.
    expect(days.eve).toEqual(['2027-12-13'])
  })

  it('leaves the other kinds of dates out: the evaluator reads those itself', () => {
    const days = overrideDaysOf(schedule(
      override('d', { type: 'date', date: '2026-12-25' }),
      override('r', { type: 'range', from: '2026-12-20', to: '2026-12-30' }),
      override('y', { type: 'yearly', month: 12, day: 25 }),
    ), [CHRISTMAS], TZ, NOW)

    expect(days).toEqual({})
  })

  it('follows a special day that was edited to another date', () => {
    const before = overrideDaysOf(schedule(override('xmas', { type: 'special_day', special_day: 'christmas' })), [CHRISTMAS], TZ, NOW)
    const after = overrideDaysOf(schedule(override('xmas', { type: 'special_day', special_day: 'christmas' })), [{ ...CHRISTMAS, month: 1, day: 6 }], TZ, NOW)

    expect(before.xmas![0]).toBe('2026-12-25')
    expect(after.xmas).toEqual(['2027-01-06', '2028-01-06'].filter(date => date <= '2028-01-19'))
  })
})

describe('overrideDaysOfLibrary', () => {
  const holiday: Schedule = { id: 'holiday', name: 'Holiday', entries: [], overrides: [override('xmas', { type: 'special_day', special_day: 'christmas' })] }
  const plain: Schedule = { id: 'plain', name: 'Plain', entries: [], overrides: [override('d', { type: 'date', date: '2026-12-25' })] }
  const empty: Schedule = { id: 'empty', name: 'Empty', entries: [], overrides: [] }

  it('has an entry for every schedule, by id, with the days of its special-day overrides', () => {
    expect(overrideDaysOfLibrary([holiday, plain, empty], () => [CHRISTMAS], TZ, NOW)).toEqual({ holiday: { xmas: ['2026-12-25', '2027-12-25'] }, plain: {}, empty: {} })
  })

  it('does not read the special days when no schedule follows one', () => {
    const list = vi.fn(() => [CHRISTMAS])

    expect(overrideDaysOfLibrary([plain, empty], list, TZ, NOW)).toEqual({ plain: {}, empty: {} })
    expect(list).not.toHaveBeenCalled()
  })

  it('is empty for an empty library', () => {
    expect(overrideDaysOfLibrary([], () => [], TZ, NOW)).toEqual({})
  })
})
