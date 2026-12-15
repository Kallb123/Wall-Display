import { describe, expect, it } from 'vitest'
import { evaluateSchedule } from '../../../shared/schedule-tick'
import {
  entryAt, nextStepAnchor, overrideCovers, overrideSchema, scheduleAt, scheduleInputSchema, scheduleSchema, screenTimetable,
} from '../../../shared/schedules'
import type { Override, Schedule, ScheduleShape } from '../../../shared/schedules'

// Date overrides (docs/schedules-plan.md §1, §2.2, §2.4; PR P.9): the day rules
// of the evaluator, with exact instants in Europe/London. In 2026 the clocks go
// forward on Sunday 29 March (01:00 UTC) and back on Sunday 25 October
// (01:00 UTC); December is GMT. Friday 25 December 2026 is Christmas Day.

const TZ = 'Europe/London'
const ALL = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const

type Entry = ScheduleShape['entries'][number]
type OverrideEntry = Override['entries'][number]
type Overrides = NonNullable<ScheduleShape['overrides']>

const at = (iso: string) => new Date(iso)
const iso = (date: Date | null | undefined) => date?.toISOString() ?? null

const steps = (...seconds: number[]) => seconds.map((value, index) => ({ view: (index % 2 === 0 ? 'month' : 'agenda') as 'month' | 'agenda', seconds: value }))
const weekPlaylist = (from: string, to: string, ...seconds: number[]): Entry => ({ days: ALL, from, to, action: { type: 'playlist', steps: steps(...seconds) } })
const weekOff = (from: string, to: string): Entry => ({ days: ALL, from, to, action: { type: 'screen_off', wake_on_presence: false } })
const playlist = (from: string, to: string, ...seconds: number[]): OverrideEntry => ({ from, to, action: { type: 'playlist', steps: steps(...seconds) } })
const off = (from: string, to: string, wake = false): OverrideEntry => ({ from, to, action: { type: 'screen_off', wake_on_presence: wake } })

function override(id: string, dates: Override['dates'], mode: Override['mode'], ...entries: OverrideEntry[]): Overrides[number] {
  return { id, dates, mode, entries }
}
const on = (date: string): Override['dates'] => ({ type: 'date', date })

const schedule = (entries: Entry[], ...overrides: Overrides): ScheduleShape => ({ entries, overrides })

describe('overrideCovers', () => {
  it('covers one date, and only it', () => {
    const dates = on('2026-12-25')
    expect(overrideCovers(dates, '2026-12-25', undefined)).toBe(true)
    expect(overrideCovers(dates, '2026-12-24', undefined)).toBe(false)
    expect(overrideCovers(dates, '2027-12-25', undefined)).toBe(false)
  })

  it('covers a range with both ends included', () => {
    const dates: Override['dates'] = { type: 'range', from: '2027-07-20', to: '2027-08-03' }
    expect(overrideCovers(dates, '2027-07-19', undefined)).toBe(false)
    expect(overrideCovers(dates, '2027-07-20', undefined)).toBe(true)
    expect(overrideCovers(dates, '2027-07-31', undefined)).toBe(true)
    expect(overrideCovers(dates, '2027-08-03', undefined)).toBe(true)
    expect(overrideCovers(dates, '2027-08-04', undefined)).toBe(false)
  })

  it('covers a date every year, and 29 February on the 28th in a year without one', () => {
    const christmas: Override['dates'] = { type: 'yearly', month: 12, day: 25 }
    expect(overrideCovers(christmas, '2026-12-25', undefined)).toBe(true)
    expect(overrideCovers(christmas, '2031-12-25', undefined)).toBe(true)
    expect(overrideCovers(christmas, '2026-12-26', undefined)).toBe(false)
    expect(overrideCovers(christmas, '2026-11-25', undefined)).toBe(false)

    const leap: Override['dates'] = { type: 'yearly', month: 2, day: 29 }
    expect(overrideCovers(leap, '2027-02-28', undefined)).toBe(true)
    expect(overrideCovers(leap, '2027-03-01', undefined)).toBe(false)
    expect(overrideCovers(leap, '2028-02-28', undefined)).toBe(false)
    expect(overrideCovers(leap, '2028-02-29', undefined)).toBe(true)
    // 1900 and 2100 are not leap years, 2000 is.
    expect(overrideCovers(leap, '2100-02-28', undefined)).toBe(true)
    expect(overrideCovers(leap, '2000-02-28', undefined)).toBe(false)
    expect(overrideCovers(leap, '2000-02-29', undefined)).toBe(true)

    // A 28 February override is not moved by a leap year.
    expect(overrideCovers({ type: 'yearly', month: 2, day: 28 }, '2028-02-28', undefined)).toBe(true)
  })

  it('looks a special-day override up in the days it is given', () => {
    const dates: Override['dates'] = { type: 'special_day', scene: 'birthday' }
    expect(overrideCovers(dates, '2026-12-20', ['2026-12-20', '2027-03-04'])).toBe(true)
    expect(overrideCovers(dates, '2027-03-04', ['2026-12-20', '2027-03-04'])).toBe(true)
    expect(overrideCovers(dates, '2026-12-21', ['2026-12-20', '2027-03-04'])).toBe(false)
    expect(overrideCovers(dates, '2026-12-20', [])).toBe(false)
    expect(overrideCovers(dates, '2026-12-20', undefined)).toBe(false)
  })
})

describe('scheduleAt: replace the day', () => {
  // Every day 08:00-20:00 a playlist; on Christmas Day 10:00-12:00 the screen is off, and nothing else runs.
  const week = schedule([weekPlaylist('08:00', '20:00', 300)], override('christmas', on('2026-12-25'), 'replace_day', off('10:00', '12:00')))

  it('hides the week\'s entries that start on the day, and runs the override\'s own', () => {
    // The day before and after are the week's.
    expect(scheduleAt(week, TZ, at('2026-12-24T09:00:00Z'))).toMatchObject({ override: null, entry: 0, kind: 'playlist' })
    expect(scheduleAt(week, TZ, at('2026-12-26T09:00:00Z'))).toMatchObject({ override: null, entry: 0, kind: 'playlist' })

    // On the day the week's 08:00 entry is gone: a gap until the override's 10:00.
    const gap = scheduleAt(week, TZ, at('2026-12-25T09:00:00Z'))
    expect(gap).toMatchObject({ override: null, entry: null, kind: null, window: null, step: null })
    expect(iso(gap.next_change_at)).toBe('2026-12-25T10:00:00.000Z')

    const inForce = scheduleAt(week, TZ, at('2026-12-25T11:00:00Z'))
    expect(inForce).toMatchObject({ override: 0, entry: 0, kind: 'screen_off', step: null })
    expect(iso(inForce.window?.start)).toBe('2026-12-25T10:00:00.000Z')
    expect(iso(inForce.window?.end)).toBe('2026-12-25T12:00:00.000Z')
    expect(iso(inForce.next_change_at)).toBe('2026-12-25T12:00:00.000Z')

    // The week's entries on Christmas afternoon are hidden too: after the override, a gap to the 26th.
    const after = scheduleAt(week, TZ, at('2026-12-25T13:00:00Z'))
    expect(after).toMatchObject({ override: null, entry: null })
    expect(iso(after.next_change_at)).toBe('2026-12-26T08:00:00.000Z')
  })

  it('names the override by its index in the list, and the entry by its index in the override', () => {
    const two = schedule(
      [weekPlaylist('08:00', '20:00', 300)],
      override('a', on('2026-12-24'), 'replace_day', off('08:00', '09:00')),
      override('b', on('2026-12-25'), 'replace_day', off('08:00', '09:00'), playlist('09:00', '10:00', 600)),
    )
    const answer = scheduleAt(two, TZ, at('2026-12-25T09:30:00Z'))
    expect(answer).toMatchObject({ override: 1, entry: 1, kind: 'playlist', step: 0 })
    expect(entryAt(two, answer)).toBe(two.overrides![1]!.entries[1])
    expect(entryAt(two, scheduleAt(two, TZ, at('2026-12-26T09:00:00Z')))).toBe(two.entries[0])
    expect(entryAt(two, scheduleAt(two, TZ, at('2026-12-26T21:00:00Z')))).toBeNull()
  })

  it('leaves the week alone when the schedule has no overrides, or an empty list', () => {
    const plain = { entries: [weekPlaylist('08:00', '20:00', 300)] }
    expect(scheduleAt(plain, TZ, at('2026-12-25T09:00:00Z'))).toMatchObject({ override: null, entry: 0 })
    expect(scheduleAt({ ...plain, overrides: [] }, TZ, at('2026-12-25T09:00:00Z'))).toMatchObject({ override: null, entry: 0 })
  })
})

describe('scheduleAt: a week entry that runs past midnight into an override day', () => {
  // The week: playlist 08:00-22:30, screen off 22:30-06:30. Christmas Day replaces the day with a playlist from 07:00.
  const week = schedule(
    [weekPlaylist('08:00', '22:30', 600), weekOff('22:30', '06:30')],
    override('christmas', on('2026-12-25'), 'replace_day', playlist('07:00', '22:00', 600, 1200)),
  )

  it('runs the Christmas Eve screen-off to 06:30 on Christmas morning', () => {
    const night = scheduleAt(week, TZ, at('2026-12-25T03:00:00Z'))
    expect(night).toMatchObject({ override: null, entry: 1, kind: 'screen_off' })
    expect(iso(night.window?.start)).toBe('2026-12-24T22:30:00.000Z')
    expect(iso(night.window?.end)).toBe('2026-12-25T06:30:00.000Z')
    expect(iso(night.next_change_at)).toBe('2026-12-25T06:30:00.000Z')
  })

  it('has a gap from 06:30 until the override\'s own entry takes over at 07:00', () => {
    const gap = scheduleAt(week, TZ, at('2026-12-25T06:30:00Z'))
    expect(gap).toMatchObject({ override: null, entry: null })
    expect(iso(gap.next_change_at)).toBe('2026-12-25T07:00:00.000Z')

    const taken = scheduleAt(week, TZ, at('2026-12-25T07:00:00Z'))
    expect(taken).toMatchObject({ override: 0, entry: 0, kind: 'playlist', step: 0 })
    expect(iso(taken.step_started_at)).toBe('2026-12-25T07:00:00.000Z')
  })

  it('does not start the week\'s 22:30 screen-off on Christmas night, because it starts on a replaced day', () => {
    expect(scheduleAt(week, TZ, at('2026-12-25T22:00:00Z'))).toMatchObject({ override: null, entry: null })
    expect(scheduleAt(week, TZ, at('2026-12-26T03:00:00Z'))).toMatchObject({ override: null, entry: null })
    expect(scheduleAt(week, TZ, at('2026-12-26T08:00:00Z'))).toMatchObject({ override: null, entry: 0 })
  })
})

describe('scheduleAt: on top', () => {
  // The week 08:00-18:00 alternates month 5 min and agenda 5 min. On Christmas Day the screen is off 12:00-13:00 on top.
  const week = schedule([weekPlaylist('08:00', '18:00', 300, 300)], override('lunch', on('2026-12-25'), 'on_top', off('12:00', '13:00')))

  it('wins where it covers, and the week carries on around it', () => {
    expect(scheduleAt(week, TZ, at('2026-12-25T08:00:00Z'))).toMatchObject({ override: null, entry: 0, step: 0 })
    expect(scheduleAt(week, TZ, at('2026-12-25T11:59:59Z'))).toMatchObject({ override: null, entry: 0 })
    expect(scheduleAt(week, TZ, at('2026-12-25T12:00:00Z'))).toMatchObject({ override: 0, entry: 0, kind: 'screen_off' })
    expect(scheduleAt(week, TZ, at('2026-12-25T12:59:59Z'))).toMatchObject({ override: 0, kind: 'screen_off' })
    expect(scheduleAt(week, TZ, at('2026-12-25T13:00:00Z'))).toMatchObject({ override: null, entry: 0, kind: 'playlist' })
    expect(scheduleAt(week, TZ, at('2026-12-25T18:00:00Z'))).toMatchObject({ override: null, entry: null })
  })

  it('counts the week\'s step from the week window\'s start, not from where the override ended', () => {
    // 13:03 is 303 minutes after 08:00; a cycle is 10 minutes, so 3 minutes in: the first step, started at 13:00.
    const after = scheduleAt(week, TZ, at('2026-12-25T13:03:00Z'))
    expect(after).toMatchObject({ entry: 0, step: 0 })
    expect(iso(after.step_started_at)).toBe('2026-12-25T13:00:00.000Z')
    // 13:07 is 7 minutes in: the second step.
    const later = scheduleAt(week, TZ, at('2026-12-25T13:07:00Z'))
    expect(later).toMatchObject({ step: 1 })
    expect(iso(later.step_started_at)).toBe('2026-12-25T13:05:00.000Z')
    // 11:59 is 239 minutes in: 9 minutes into the cycle, the second step, which ends at 12:00 where the override starts.
    const before = scheduleAt(week, TZ, at('2026-12-25T11:59:00Z'))
    expect(before).toMatchObject({ step: 1 })
    expect(iso(before.next_change_at)).toBe('2026-12-25T12:00:00.000Z')
  })

  it('says the override\'s start and end are the next changes', () => {
    expect(iso(scheduleAt(week, TZ, at('2026-12-25T12:30:00Z')).next_change_at)).toBe('2026-12-25T13:00:00.000Z')
    // Before it: the next step change (12:00 is also a step boundary).
    expect(iso(scheduleAt(week, TZ, at('2026-12-25T11:51:00Z')).next_change_at)).toBe('2026-12-25T11:55:00.000Z')
    expect(iso(scheduleAt(week, TZ, at('2026-12-25T11:56:00Z')).next_change_at)).toBe('2026-12-25T12:00:00.000Z')
  })

  it('wins over a week entry that opened the day before', () => {
    const night = schedule([weekOff('22:30', '06:30')], override('early', on('2026-12-25'), 'on_top', playlist('05:00', '06:00', 600)))
    expect(scheduleAt(night, TZ, at('2026-12-25T04:00:00Z'))).toMatchObject({ override: null, kind: 'screen_off' })
    expect(scheduleAt(night, TZ, at('2026-12-25T05:30:00Z'))).toMatchObject({ override: 0, kind: 'playlist' })
    expect(scheduleAt(night, TZ, at('2026-12-25T06:10:00Z'))).toMatchObject({ override: null, kind: 'screen_off' })
  })
})

describe('scheduleAt: priority between overrides', () => {
  const xmas = on('2026-12-25')

  it('lets the first override in the list win where two on top cover the same time', () => {
    const a = override('a', xmas, 'on_top', playlist('10:00', '12:00', 600))
    const b = override('b', xmas, 'on_top', off('11:00', '13:00'))
    const week = [weekPlaylist('08:00', '18:00', 300)]

    expect(scheduleAt(schedule(week, a, b), TZ, at('2026-12-25T10:30:00Z'))).toMatchObject({ override: 0, kind: 'playlist' })
    expect(scheduleAt(schedule(week, a, b), TZ, at('2026-12-25T11:30:00Z'))).toMatchObject({ override: 0, kind: 'playlist' })
    expect(scheduleAt(schedule(week, a, b), TZ, at('2026-12-25T12:30:00Z'))).toMatchObject({ override: 1, kind: 'screen_off' })
    expect(scheduleAt(schedule(week, a, b), TZ, at('2026-12-25T13:30:00Z'))).toMatchObject({ override: null, kind: 'playlist' })
    // Swapped, the other wins.
    expect(scheduleAt(schedule(week, b, a), TZ, at('2026-12-25T11:30:00Z'))).toMatchObject({ override: 0, kind: 'screen_off' })
    expect(scheduleAt(schedule(week, b, a), TZ, at('2026-12-25T10:30:00Z'))).toMatchObject({ override: 1, kind: 'playlist' })
  })

  it('ignores a lower replace_day override where a higher one covers the day', () => {
    const high = override('high', xmas, 'replace_day', playlist('08:00', '12:00', 600))
    const low = override('low', xmas, 'replace_day', off('08:00', '18:00'))
    const answer = schedule([weekPlaylist('06:00', '20:00', 300)], high, low)

    expect(scheduleAt(answer, TZ, at('2026-12-25T10:00:00Z'))).toMatchObject({ override: 0, kind: 'playlist' })
    // After the higher one's entry, the lower one does not fill in, and nor does the week.
    expect(scheduleAt(answer, TZ, at('2026-12-25T14:00:00Z'))).toMatchObject({ override: null, entry: null })
    expect(scheduleAt(answer, TZ, at('2026-12-25T07:00:00Z'))).toMatchObject({ override: null, entry: null })
  })

  it('lets the first replace_day in the list decide, whatever else covers the day', () => {
    const range: Override['dates'] = { type: 'range', from: '2026-12-24', to: '2026-12-26' }
    const wide = override('wide', range, 'replace_day', off('08:00', '09:00'))
    const christmas = override('christmas', xmas, 'replace_day', playlist('08:00', '09:00', 600))
    // The range is first: on the 25th it decides, so Christmas Day's own entries do not run.
    expect(scheduleAt(schedule([], wide, christmas), TZ, at('2026-12-25T08:30:00Z'))).toMatchObject({ override: 0, kind: 'screen_off' })
    // Christmas first: it decides on the 25th, and the range on the 24th and 26th.
    expect(scheduleAt(schedule([], christmas, wide), TZ, at('2026-12-25T08:30:00Z'))).toMatchObject({ override: 0, kind: 'playlist' })
    expect(scheduleAt(schedule([], christmas, wide), TZ, at('2026-12-24T08:30:00Z'))).toMatchObject({ override: 1, kind: 'screen_off' })
    expect(scheduleAt(schedule([], christmas, wide), TZ, at('2026-12-26T08:30:00Z'))).toMatchObject({ override: 1, kind: 'screen_off' })
  })

  it('still applies a lower override\'s on_top entries on a day a higher one replaced', () => {
    const high = override('high', xmas, 'replace_day', playlist('08:00', '12:00', 600))
    const low = override('low', xmas, 'on_top', off('10:00', '14:00'))
    const answer = schedule([weekPlaylist('06:00', '20:00', 300)], high, low)

    expect(scheduleAt(answer, TZ, at('2026-12-25T09:00:00Z'))).toMatchObject({ override: 0, kind: 'playlist' })
    // Both cover 10:00-12:00: the higher wins.
    expect(scheduleAt(answer, TZ, at('2026-12-25T11:00:00Z'))).toMatchObject({ override: 0, kind: 'playlist' })
    // After the higher one ends the lower one's entry is still there, and the week is not.
    expect(scheduleAt(answer, TZ, at('2026-12-25T13:00:00Z'))).toMatchObject({ override: 1, kind: 'screen_off' })
    expect(scheduleAt(answer, TZ, at('2026-12-25T15:00:00Z'))).toMatchObject({ override: null, entry: null })
  })

  it('lets an on_top override above a replace_day one win where they overlap', () => {
    const top = override('top', xmas, 'on_top', off('10:00', '11:00'))
    const replace = override('replace', xmas, 'replace_day', playlist('08:00', '12:00', 600))
    const answer = schedule([weekPlaylist('06:00', '20:00', 300)], top, replace)

    expect(scheduleAt(answer, TZ, at('2026-12-25T09:00:00Z'))).toMatchObject({ override: 1, kind: 'playlist' })
    expect(scheduleAt(answer, TZ, at('2026-12-25T10:30:00Z'))).toMatchObject({ override: 0, kind: 'screen_off' })
    expect(scheduleAt(answer, TZ, at('2026-12-25T11:30:00Z'))).toMatchObject({ override: 1, kind: 'playlist' })
  })
})

describe('scheduleAt: windows of an override', () => {
  it('runs an all-day entry (00:00 to 00:00) for the whole day, 24 hours from midnight', () => {
    const week = schedule([weekPlaylist('08:00', '20:00', 300)], override('christmas', on('2026-12-25'), 'replace_day', playlist('00:00', '00:00', 600, 1200)))

    expect(scheduleAt(week, TZ, at('2026-12-24T23:59:59Z'))).toMatchObject({ override: null, entry: null })
    const start = scheduleAt(week, TZ, at('2026-12-25T00:00:00Z'))
    expect(start).toMatchObject({ override: 0, entry: 0, step: 0 })
    expect(iso(start.window?.start)).toBe('2026-12-25T00:00:00.000Z')
    expect(iso(start.window?.end)).toBe('2026-12-26T00:00:00.000Z')
    expect(iso(start.next_change_at)).toBe('2026-12-25T00:10:00.000Z')
    // Counted from midnight: 10:15 is 615 minutes in, 15 minutes into the 30-minute cycle: the second step (10 minutes of the first).
    const mid = scheduleAt(week, TZ, at('2026-12-25T10:15:00Z'))
    expect(mid).toMatchObject({ step: 1 })
    expect(iso(mid.step_started_at)).toBe('2026-12-25T10:10:00.000Z')
    expect(scheduleAt(week, TZ, at('2026-12-25T23:59:59Z'))).toMatchObject({ override: 0 })
    expect(scheduleAt(week, TZ, at('2026-12-26T00:00:00Z'))).toMatchObject({ override: null, entry: null })
    expect(scheduleAt(week, TZ, at('2026-12-26T08:00:00Z'))).toMatchObject({ override: null, entry: 0 })
  })

  it('lets an entry run past midnight into a day the override does not cover', () => {
    const week = schedule([weekPlaylist('08:00', '20:00', 300)], override('christmas', on('2026-12-25'), 'replace_day', off('23:00', '07:30')))

    const late = scheduleAt(week, TZ, at('2026-12-25T23:30:00Z'))
    expect(late).toMatchObject({ override: 0, kind: 'screen_off' })
    expect(iso(late.window?.start)).toBe('2026-12-25T23:00:00.000Z')
    expect(iso(late.window?.end)).toBe('2026-12-26T07:30:00.000Z')

    // Boxing Day is not covered, but the window still runs; the week resumes at 08:00.
    expect(scheduleAt(week, TZ, at('2026-12-26T03:00:00Z'))).toMatchObject({ override: 0, kind: 'screen_off' })
    expect(scheduleAt(week, TZ, at('2026-12-26T07:30:00Z'))).toMatchObject({ override: null, entry: null })
    expect(scheduleAt(week, TZ, at('2026-12-26T08:00:00Z'))).toMatchObject({ override: null, entry: 0 })
  })

  it('runs a past-midnight entry on each day of a range, and its tail on the day after the range', () => {
    const week = schedule([], override('trip', { type: 'range', from: '2026-12-24', to: '2026-12-25' }, 'replace_day', off('23:00', '07:30')))

    expect(scheduleAt(week, TZ, at('2026-12-24T22:59:00Z'))).toMatchObject({ override: null, entry: null })
    expect(scheduleAt(week, TZ, at('2026-12-24T23:00:00Z'))).toMatchObject({ override: 0 })
    expect(scheduleAt(week, TZ, at('2026-12-25T10:00:00Z'))).toMatchObject({ override: null, entry: null })
    expect(scheduleAt(week, TZ, at('2026-12-25T23:30:00Z'))).toMatchObject({ override: 0 })
    expect(scheduleAt(week, TZ, at('2026-12-26T07:29:00Z'))).toMatchObject({ override: 0 })
    expect(scheduleAt(week, TZ, at('2026-12-26T23:30:00Z'))).toMatchObject({ override: null, entry: null })
  })
})

describe('scheduleAt: clock changes inside a range override', () => {
  // A range override that replaces the days with an all-day playlist, and a week with an entry on every day.
  const week = (from: string, to: string) => schedule(
    [weekPlaylist('08:00', '20:00', 300)],
    override('holiday', { type: 'range', from, to }, 'replace_day', playlist('00:00', '00:00', 3600, 3600)),
  )

  it('makes the day the clocks go forward (29 March 2026) 23 hours long, with the days around it 24', () => {
    const range = week('2026-03-28', '2026-03-30')
    const before = scheduleAt(range, TZ, at('2026-03-28T12:00:00Z'))
    expect(iso(before.window?.start)).toBe('2026-03-28T00:00:00.000Z')
    expect(iso(before.window?.end)).toBe('2026-03-29T00:00:00.000Z')

    const change = scheduleAt(range, TZ, at('2026-03-29T12:00:00Z'))
    expect(change).toMatchObject({ override: 0, entry: 0 })
    expect(iso(change.window?.start)).toBe('2026-03-29T00:00:00.000Z')
    expect(iso(change.window?.end)).toBe('2026-03-29T23:00:00.000Z')

    const after = scheduleAt(range, TZ, at('2026-03-29T23:00:00Z'))
    expect(after).toMatchObject({ override: 0, entry: 0 })
    expect(iso(after.window?.start)).toBe('2026-03-29T23:00:00.000Z')
    expect(iso(after.window?.end)).toBe('2026-03-30T23:00:00.000Z')

    // The week's entries on every day of the range are replaced, the change day included; the 31st is the week's.
    // (08:00 on the 31st is 07:00 UTC, in summer time.)
    expect(scheduleAt(range, TZ, at('2026-03-31T06:59:00Z'))).toMatchObject({ override: null, entry: null })
    expect(scheduleAt(range, TZ, at('2026-03-31T07:00:00Z'))).toMatchObject({ override: null, entry: 0 })
  })

  it('makes the day the clocks go back (25 October 2026) 25 hours long, steps keeping their real length', () => {
    const range = week('2026-10-24', '2026-10-26')
    const change = scheduleAt(range, TZ, at('2026-10-25T12:00:00Z'))
    expect(change).toMatchObject({ override: 0, entry: 0 })
    expect(iso(change.window?.start)).toBe('2026-10-24T23:00:00.000Z')
    expect(iso(change.window?.end)).toBe('2026-10-26T00:00:00.000Z')
    // 13 real hours after the window opened, with steps of an hour each in a two-hour cycle: the second step, just begun.
    expect(change).toMatchObject({ step: 1 })
    expect(iso(change.step_started_at)).toBe('2026-10-25T12:00:00.000Z')
    // The repeated hour (01:00 to 02:00 twice) gives two steps, not one.
    expect(iso(scheduleAt(range, TZ, at('2026-10-25T00:30:00Z')).next_change_at)).toBe('2026-10-25T01:00:00.000Z')
    expect(iso(scheduleAt(range, TZ, at('2026-10-25T01:30:00Z')).next_change_at)).toBe('2026-10-25T02:00:00.000Z')

    expect(scheduleAt(range, TZ, at('2026-10-26T00:00:00Z'))).toMatchObject({ override: 0 })
  })
})

describe('scheduleAt: yearly overrides on 29 February', () => {
  const week = schedule([weekPlaylist('08:00', '20:00', 300)], override('leap', { type: 'yearly', month: 2, day: 29 }, 'replace_day', off('09:00', '10:00')))

  it('falls on 28 February in a year without one, and on the 29th in a leap year', () => {
    // 2027 has no 29 February: the 28th (a Sunday) is the override's, and 1 March is the week's.
    expect(scheduleAt(week, TZ, at('2027-02-28T09:30:00Z'))).toMatchObject({ override: 0, kind: 'screen_off' })
    expect(scheduleAt(week, TZ, at('2027-02-28T08:30:00Z'))).toMatchObject({ override: null, entry: null })
    expect(scheduleAt(week, TZ, at('2027-03-01T09:30:00Z'))).toMatchObject({ override: null, entry: 0 })
    // 2028 does: the 28th is the week's, the 29th the override's.
    expect(scheduleAt(week, TZ, at('2028-02-28T09:30:00Z'))).toMatchObject({ override: null, entry: 0 })
    expect(scheduleAt(week, TZ, at('2028-02-29T09:30:00Z'))).toMatchObject({ override: 0, kind: 'screen_off' })
  })
})

describe('scheduleAt: special-day overrides', () => {
  const week = schedule(
    [weekPlaylist('08:00', '20:00', 300)],
    override('birthdays', { type: 'special_day', scene: 'birthday' }, 'on_top', playlist('07:00', '09:00', 600)),
  )

  it('follows the override days it is given', () => {
    expect(scheduleAt(week, TZ, at('2026-12-20T07:30:00Z'), {}, { birthdays: ['2026-12-20'] })).toMatchObject({ override: 0, kind: 'playlist' })
    expect(scheduleAt(week, TZ, at('2026-12-21T07:30:00Z'), {}, { birthdays: ['2026-12-20'] })).toMatchObject({ override: null, entry: null })
    expect(scheduleAt(week, TZ, at('2026-12-21T08:30:00Z'), {}, { birthdays: ['2026-12-20'] })).toMatchObject({ override: null, entry: 0 })
  })

  it('covers nothing without days for it, or with days for another override', () => {
    expect(scheduleAt(week, TZ, at('2026-12-20T07:30:00Z'))).toMatchObject({ override: null, entry: null })
    expect(scheduleAt(week, TZ, at('2026-12-20T07:30:00Z'), {}, { other: ['2026-12-20'] })).toMatchObject({ override: null, entry: null })
    expect(scheduleAt(week, TZ, at('2026-12-20T07:30:00Z'), {}, { birthdays: [] })).toMatchObject({ override: null, entry: null })
  })

  it('moves with the special day: the same override on another list of days', () => {
    const was = { birthdays: ['2026-12-20'] }
    const moved = { birthdays: ['2026-12-23'] }
    expect(scheduleAt(week, TZ, at('2026-12-20T07:30:00Z'), {}, was).override).toBe(0)
    expect(scheduleAt(week, TZ, at('2026-12-20T07:30:00Z'), {}, moved).override).toBeNull()
    expect(scheduleAt(week, TZ, at('2026-12-23T07:30:00Z'), {}, was).override).toBeNull()
    expect(scheduleAt(week, TZ, at('2026-12-23T07:30:00Z'), {}, moved).override).toBe(0)
  })

  it('does the same for a replace_day override, and a next_change_at that sees the override day', () => {
    const replace = schedule([weekPlaylist('08:00', '20:00', 300)], override('birthdays', { type: 'special_day', special_day: 'isla' }, 'replace_day', off('10:00', '11:00')))
    const days = { birthdays: ['2027-03-04'] }
    // The wall on the day before is the week's, and its look-ahead sees the 4th's change.
    expect(iso(scheduleAt(replace, TZ, at('2027-03-03T21:00:00Z'), {}, days).next_change_at)).toBe('2027-03-04T10:00:00.000Z')
    expect(iso(scheduleAt(replace, TZ, at('2027-03-03T21:00:00Z'), {}, {}).next_change_at)).toBe('2027-03-04T08:00:00.000Z')
  })
})

describe('nextStepAnchor with an override', () => {
  it('skips the override\'s playlist, not the week\'s', () => {
    const week = schedule([weekPlaylist('08:00', '18:00', 300, 300)], override('christmas', on('2026-12-25'), 'replace_day', playlist('08:00', '18:00', 600, 600, 600)))
    const now = at('2026-12-25T09:00:00Z')
    const anchor = nextStepAnchor(week, TZ, now)!
    // 09:00 is 60 min in: a cycle of 30 min, so 0 into it: step 0. Next step goes to step 1, which starts now.
    expect(iso(anchor.window_start)).toBe('2026-12-25T08:00:00.000Z')
    expect(iso(anchor.at)).toBe('2026-12-25T08:50:00.000Z')
    const skipped = scheduleAt(week, TZ, now, { anchor })
    expect(skipped).toMatchObject({ override: 0, step: 1 })
    expect(iso(skipped.step_started_at)).toBe('2026-12-25T09:00:00.000Z')
  })
})

describe('screenTimetable with overrides', () => {
  const nightly = weekOff('22:30', '06:30')

  it('cuts a week screen-off where a playlist override covers part of it', () => {
    const week = schedule([nightly], override('party', on('2026-12-25'), 'on_top', playlist('00:00', '03:00', 600)))
    const windows = screenTimetable(week, TZ, at('2026-12-24T12:00:00Z'), 2)

    expect(windows.map(window => [iso(window.start), iso(window.end), window.wake_on_presence])).toEqual([
      ['2026-12-24T22:30:00.000Z', '2026-12-25T00:00:00.000Z', false],
      ['2026-12-25T03:00:00.000Z', '2026-12-25T06:30:00.000Z', false],
      ['2026-12-25T22:30:00.000Z', '2026-12-26T06:30:00.000Z', false],
    ])
  })

  it('drops a week screen-off a playlist override covers whole', () => {
    const week = schedule([nightly], override('party', on('2026-12-25'), 'on_top', playlist('00:00', '12:00', 600)))
    const windows = screenTimetable(week, TZ, at('2026-12-24T12:00:00Z'), 1)

    expect(windows.map(window => [iso(window.start), iso(window.end)])).toEqual([['2026-12-24T22:30:00.000Z', '2026-12-25T00:00:00.000Z']])
  })

  it('adds an override\'s screen-off window, with its own wake setting, and leaves out the week\'s that the day replaced', () => {
    const week = schedule([nightly], override('christmas', on('2026-12-25'), 'replace_day', off('20:00', '23:00', true)))
    const windows = screenTimetable(week, TZ, at('2026-12-24T12:00:00Z'), 3)

    expect(windows.map(window => [iso(window.start), iso(window.end), window.wake_on_presence])).toEqual([
      ['2026-12-24T22:30:00.000Z', '2026-12-25T06:30:00.000Z', false],
      ['2026-12-25T20:00:00.000Z', '2026-12-25T23:00:00.000Z', true],
      ['2026-12-26T22:30:00.000Z', '2026-12-27T06:30:00.000Z', false],
    ])
  })

  it('reads special-day overrides from the days it is given', () => {
    const week = schedule([], override('birthdays', { type: 'special_day', scene: 'birthday' }, 'on_top', off('10:00', '11:00')))
    expect(screenTimetable(week, TZ, at('2026-12-20T00:00:00Z'), 3)).toEqual([])
    expect(screenTimetable(week, TZ, at('2026-12-20T00:00:00Z'), 3, { birthdays: ['2026-12-21'] }).map(window => iso(window.start))).toEqual(['2026-12-21T10:00:00.000Z'])
  })
})

describe('evaluateSchedule with overrides', () => {
  const christmas: Schedule = {
    id: 'kitchen',
    name: 'Kitchen',
    entries: [weekPlaylist('08:00', '20:00', 300)],
    overrides: [
      { id: 'christmas', name: 'Christmas Day', dates: on('2026-12-25'), mode: 'replace_day', entries: [playlist('09:00', '12:00', 600, 600), off('12:00', '13:00', true)] },
      { id: 'birthdays', name: 'Birthdays', dates: { type: 'special_day', scene: 'birthday' }, mode: 'on_top', entries: [playlist('14:00', '15:00', 600)] },
    ],
  }

  it('sets tick.override to the id of the override in charge, and entry to its index there', () => {
    const { tick, nextAt } = evaluateSchedule(christmas, TZ, at('2026-12-25T10:15:00Z'), null, [])
    expect(tick).toMatchObject({ schedule: 'kitchen', override: 'christmas', entry: 0, kind: 'playlist', step: 1, show: { view: 'agenda', layout: null, photo_feed: null } })
    expect(tick.window_start).toBe('2026-12-25T09:00:00.000Z')
    expect(tick.entry_ends_at).toBe('2026-12-25T12:00:00.000Z')
    expect(iso(nextAt)).toBe('2026-12-25T10:20:00.000Z')

    const screenOff = evaluateSchedule(christmas, TZ, at('2026-12-25T12:30:00Z'), null, []).tick
    expect(screenOff).toMatchObject({ override: 'christmas', entry: 1, kind: 'screen_off', wake_on_presence: true, show: null })
  })

  it('has no override for the week\'s own entry or a gap', () => {
    expect(evaluateSchedule(christmas, TZ, at('2026-12-24T10:00:00Z'), null, []).tick).toMatchObject({ override: null, entry: 0, kind: 'playlist' })
    const gap = evaluateSchedule(christmas, TZ, at('2026-12-25T08:30:00Z'), null, []).tick
    expect(gap).toMatchObject({ override: null, entry: null, kind: null, show: null })
    expect(gap.entry_ends_at).toBe('2026-12-25T09:00:00.000Z')
  })

  it('uses the override days it is given', () => {
    expect(evaluateSchedule(christmas, TZ, at('2026-12-20T14:30:00Z'), null, []).tick.override).toBeNull()
    const days = { birthdays: ['2026-12-20'] }
    expect(evaluateSchedule(christmas, TZ, at('2026-12-20T14:30:00Z'), null, [], days).tick).toMatchObject({ override: 'birthdays', entry: 0 })
  })
})

describe('override and schedule schemas', () => {
  const entry = { from: '09:00', to: '10:00', action: { type: 'screen_off' } }
  const valid = { id: 'christmas', name: 'Christmas Day', dates: { type: 'date', date: '2026-12-25' }, mode: 'replace_day', entries: [entry] }
  const issues = (result: { success: boolean, error?: { issues: { path: PropertyKey[], message: string }[] } }) => result.success ? [] : result.error!.issues

  it('accepts each kind of dates', () => {
    for (const dates of [
      { type: 'date', date: '2026-12-25' },
      { type: 'range', from: '2027-07-20', to: '2027-08-03' },
      { type: 'range', from: '2027-07-20', to: '2027-07-20' },
      { type: 'yearly', month: 12, day: 25 },
      { type: 'yearly', month: 2, day: 29 },
      { type: 'special_day', special_day: 'isla' },
      { type: 'special_day', scene: 'birthday' },
    ]) {
      expect(overrideSchema.safeParse({ ...valid, dates }).success, JSON.stringify(dates)).toBe(true)
    }
  })

  it('refuses a date that is not a real one, or not in that shape', () => {
    for (const date of ['2026-02-30', '2026-13-01', '2026-00-10', '2026-04-31', '2027-02-29', '25-12-2026', '2026-12-5', 'Christmas', '']) {
      expect(overrideSchema.safeParse({ ...valid, dates: { type: 'date', date } }).success, date).toBe(false)
    }
    expect(overrideSchema.safeParse({ ...valid, dates: { type: 'date', date: '2028-02-29' } }).success).toBe(true)
    expect(issues(overrideSchema.safeParse({ ...valid, dates: { type: 'range', from: '2026-02-30', to: '2026-03-01' } })).map(issue => issue.path.join('.'))).toContain('dates.from')
  })

  it('refuses a range that ends before it starts, on the end', () => {
    const result = overrideSchema.safeParse({ ...valid, dates: { type: 'range', from: '2027-08-03', to: '2027-07-20' } })
    expect(issues(result).map(issue => issue.path.join('.'))).toEqual(['dates.to'])
  })

  it('refuses a yearly date that no year has', () => {
    for (const [month, day] of [[2, 30], [4, 31], [6, 31], [9, 31], [11, 31], [0, 1], [13, 1], [1, 0], [12, 32], [1.5, 1]]) {
      expect(overrideSchema.safeParse({ ...valid, dates: { type: 'yearly', month, day } }).success, `${month}-${day}`).toBe(false)
    }
  })

  it('wants a special-day override to name exactly one of a special day and a scene', () => {
    expect(overrideSchema.safeParse({ ...valid, dates: { type: 'special_day', special_day: 'isla', scene: 'birthday' } }).success).toBe(false)
    expect(overrideSchema.safeParse({ ...valid, dates: { type: 'special_day' } }).success).toBe(false)
    expect(overrideSchema.safeParse({ ...valid, dates: { type: 'special_day', special_day: '' } }).success).toBe(false)
  })

  it('refuses an unknown mode, type or key, and a bad id or name', () => {
    expect(overrideSchema.safeParse({ ...valid, mode: 'merge' }).success).toBe(false)
    expect(overrideSchema.safeParse({ ...valid, dates: { type: 'weekly' } }).success).toBe(false)
    expect(overrideSchema.safeParse({ ...valid, extra: 1 }).success).toBe(false)
    expect(overrideSchema.safeParse({ ...valid, id: 'Christmas Day' }).success).toBe(false)
    expect(overrideSchema.safeParse({ ...valid, id: '' }).success).toBe(false)
    expect(overrideSchema.safeParse({ ...valid, name: ' ' }).success).toBe(false)
    expect(overrideSchema.safeParse({ ...valid, entries: [{ ...entry, days: ['mon'] }] }).success).toBe(false)
  })

  it('wants one to 20 entries', () => {
    expect(overrideSchema.safeParse({ ...valid, entries: [] }).success).toBe(false)
    const hours = (count: number) => Array.from({ length: count }, (_, index) => ({ from: `${String(index).padStart(2, '0')}:00`, to: `${String(index).padStart(2, '0')}:30`, action: { type: 'screen_off' } }))
    expect(overrideSchema.safeParse({ ...valid, entries: hours(20) }).success).toBe(true)
    const tooMany = [...hours(20), { from: '20:00', to: '20:30', action: { type: 'screen_off' } }]
    const result = overrideSchema.safeParse({ ...valid, entries: tooMany })
    expect(result.success).toBe(false)
    expect(issues(result)[0]!.path).toEqual(['entries'])
  })

  it('refuses overlapping entries, on the later one, but not ones that touch', () => {
    const clash = overrideSchema.safeParse({ ...valid, entries: [{ ...entry, from: '09:00', to: '11:00' }, { ...entry, from: '10:00', to: '12:00' }] })
    expect(issues(clash).map(issue => issue.path.join('.'))).toEqual(['entries.1'])
    // Past midnight, within the one day: 22:00-04:00 and 23:00-23:30 overlap.
    expect(overrideSchema.safeParse({ ...valid, entries: [{ ...entry, from: '22:00', to: '04:00' }, { ...entry, from: '23:00', to: '23:30' }] }).success).toBe(false)
    // All day overlaps anything.
    expect(overrideSchema.safeParse({ ...valid, entries: [{ ...entry, from: '00:00', to: '00:00' }, { ...entry, from: '12:00', to: '13:00' }] }).success).toBe(false)
    // Back to back is fine.
    expect(overrideSchema.safeParse({ ...valid, entries: [{ ...entry, from: '09:00', to: '10:00' }, { ...entry, from: '10:00', to: '11:00' }] }).success).toBe(true)
    // A window that runs to 02:00 and another that starts at 02:00 touch only.
    expect(overrideSchema.safeParse({ ...valid, entries: [{ ...entry, from: '22:00', to: '02:00' }, { ...entry, from: '02:00', to: '03:00' }] }).success).toBe(true)
  })

  const week = { id: 'kitchen', name: 'Kitchen', entries: [{ days: ['mon'], ...entry }] }

  it('gives a schedule with no overrides an empty list (one stored before P.9)', () => {
    expect(scheduleSchema.parse(week).overrides).toEqual([])
    expect(scheduleInputSchema.parse({ name: 'Kitchen', entries: [] }).overrides).toEqual([])
  })

  it('refuses a repeated override id, on the later one', () => {
    const result = scheduleSchema.safeParse({ ...week, overrides: [valid, { ...valid, name: 'Again' }] })
    expect(issues(result).map(issue => issue.path.join('.'))).toEqual(['overrides.1.id'])
    expect(scheduleInputSchema.safeParse({ name: 'Kitchen', entries: [], overrides: [valid, valid] }).success).toBe(false)
    expect(scheduleSchema.safeParse({ ...week, overrides: [valid, { ...valid, id: 'boxing-day' }] }).success).toBe(true)
  })

  it('allows at most 50 overrides', () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => ({ ...valid, id: `day-${index}` }))
    expect(scheduleSchema.safeParse({ ...week, overrides: many(50) }).success).toBe(true)
    expect(scheduleSchema.safeParse({ ...week, overrides: many(51) }).success).toBe(false)
  })
})
