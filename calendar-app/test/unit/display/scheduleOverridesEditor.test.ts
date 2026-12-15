import { describe, expect, it } from 'vitest'
import { overrideSchema } from '../../../shared/schedules'
import type { Override, OverrideEntry } from '../../../shared/schedules'
import type { SpecialDay } from '../../../shared/special-days'
import {
  newOverride,
  newOverrideEntry,
  newOverrideId,
  overrideDatesLabel,
  overrideDatesOfKind,
  overrideDayLabel,
  overrideEntriesLabel,
  overrideEntryLabel,
  scheduleOverrideDaysFrom,
  scheduleOverrideErrors,
  scheduleOverrideReach,
  upcomingOverrideDays,
} from '../../../app/utils/scheduleOverrides'
import type { OverrideFollowables } from '../../../app/utils/scheduleOverrides'

// The Schedules tab's date overrides (PR P.9): the helpers behind the editor.

const TZ = 'Europe/London'
// A Tuesday.
const NOW = new Date('2026-12-15T10:00:00Z')

const ALL_DAY_PHOTOS: OverrideEntry = { from: '00:00', to: '00:00', action: { type: 'playlist', steps: [{ view: 'photo', seconds: 1200 }] } }
const MORNING: OverrideEntry = { from: '07:00', to: '09:00', action: { type: 'playlist', steps: [{ view: 'agenda', seconds: 120 }] } }
const NIGHT: OverrideEntry = { from: '23:00', to: '07:30', action: { type: 'screen_off', wake_on_presence: false } }

const CHRISTMAS: Override = { id: 'christmas', name: 'Christmas Day', dates: { type: 'yearly', month: 12, day: 25 }, mode: 'replace_day', entries: [ALL_DAY_PHOTOS] }
const BIRTHDAYS: Override = { id: 'birthdays', name: 'Birthdays', dates: { type: 'special_day', scene: 'birthday' }, mode: 'on_top', entries: [MORNING] }
const HOLIDAY: Override = { id: 'holiday', name: 'Holiday', dates: { type: 'range', from: '2026-12-21', to: '2027-01-03' }, mode: 'replace_day', entries: [{ ...MORNING, from: '08:00', to: '22:00' }] }

const FOLLOWABLES: OverrideFollowables = {
  specialDays: [{ id: 'isla', name: 'Isla\'s birthday', scene_id: 'birthday' }],
  scenes: [{ id: 'birthday', name: 'Birthday' }],
}

const SPECIAL_DAY_BASE = {
  repeat: 'yearly', year: null, who: null, since_year: null, person_id: null, scene_id: 'birthday', created_at: '', updated_at: '',
} as const

function specialDay(id: string, month: number, day: number, scene: string | null = 'birthday'): SpecialDay {
  return { ...SPECIAL_DAY_BASE, id, name: id, month, day, scene_id: scene } as unknown as SpecialDay
}

const CONTEXT = { layouts: [{ id: 'kitchen' }], photosConfigured: true, followables: FOLLOWABLES }

describe('new overrides', () => {
  it('gives an id no other override has', () => {
    expect(newOverrideId([])).toBe('override-1')
    expect(newOverrideId([{ id: 'override-2' }, { id: 'x' }])).toBe('override-3')
    expect(newOverrideId([{ id: 'override-2' }])).toBe('override-3')
  })

  it('starts on today every year, replacing the day all day, and passes the schema once named', () => {
    const override = newOverride([], '2026-12-15')
    expect(override.dates).toEqual({ type: 'yearly', month: 12, day: 15 })
    expect(override.mode).toBe('replace_day')
    expect(override.entries).toEqual([newOverrideEntry()])
    expect(overrideSchema.safeParse({ ...override, name: 'Test' }).success).toBe(true)
  })
})

describe('changing the kind of days', () => {
  it('carries the date over where it can', () => {
    expect(overrideDatesOfKind({ type: 'date', date: '2027-07-20' }, 'range', '2026-12-15', FOLLOWABLES)).toEqual({ type: 'range', from: '2027-07-20', to: '2027-07-20' })
    expect(overrideDatesOfKind({ type: 'range', from: '2027-07-20', to: '2027-08-03' }, 'yearly', '2026-12-15', FOLLOWABLES)).toEqual({ type: 'yearly', month: 7, day: 20 })
    expect(overrideDatesOfKind({ type: 'yearly', month: 12, day: 25 }, 'date', '2026-12-15', FOLLOWABLES)).toEqual({ type: 'date', date: '2026-12-15' })
  })

  it('picks the first special day, then the first scene, then nothing', () => {
    expect(overrideDatesOfKind({ type: 'date', date: '2027-07-20' }, 'special_day', '2026-12-15', FOLLOWABLES)).toEqual({ type: 'special_day', special_day: 'isla' })
    expect(overrideDatesOfKind({ type: 'date', date: '2027-07-20' }, 'special_day', '2026-12-15', { specialDays: [], scenes: FOLLOWABLES.scenes })).toEqual({ type: 'special_day', scene: 'birthday' })
    expect(overrideDatesOfKind({ type: 'date', date: '2027-07-20' }, 'special_day', '2026-12-15', { specialDays: [], scenes: [] })).toEqual({ type: 'special_day', special_day: '' })
  })
})

describe('words', () => {
  it('names the days', () => {
    expect(overrideDatesLabel(CHRISTMAS.dates, FOLLOWABLES)).toBe('25 Dec every year')
    expect(overrideDatesLabel({ type: 'date', date: '2026-12-25' }, FOLLOWABLES)).toBe('25 Dec 2026')
    expect(overrideDatesLabel({ type: 'range', from: '2027-07-20', to: '2027-08-03' }, FOLLOWABLES)).toBe('20 Jul 2027 to 3 Aug 2027')
    expect(overrideDatesLabel({ type: 'special_day', special_day: 'isla' }, FOLLOWABLES)).toBe('Isla\'s birthday')
    expect(overrideDatesLabel(BIRTHDAYS.dates, FOLLOWABLES)).toBe('Every day with the Birthday scene')
    expect(overrideDatesLabel({ type: 'special_day', special_day: 'gone' }, FOLLOWABLES)).toBe('A deleted special day')
    expect(overrideDatesLabel({ type: 'special_day', scene: 'gone' }, FOLLOWABLES)).toBe('A deleted scene')
  })

  it('names the entries and days', () => {
    expect(overrideEntryLabel(ALL_DAY_PHOTOS)).toBe('All day')
    expect(overrideEntryLabel(MORNING)).toBe('07:00–09:00')
    expect(overrideEntriesLabel([ALL_DAY_PHOTOS, NIGHT], [])).toBe('Photo frame 20 min, all day; Screen off, 23:00–07:30')
    expect(overrideDayLabel('2026-12-25')).toBe('Fri 25 Dec')
  })
})

describe('checks', () => {
  it('passes good overrides', () => {
    expect(scheduleOverrideErrors([CHRISTMAS, BIRTHDAYS, HOLIDAY], CONTEXT)).toEqual([])
  })

  it('wants a name, unique among the overrides', () => {
    const errors = scheduleOverrideErrors([{ ...CHRISTMAS, name: ' ' }, CHRISTMAS, { ...HOLIDAY, name: 'christmas day' }], CONTEXT)
    expect(errors).toEqual([
      { path: 'overrides.0.name', message: 'Name is needed.' },
      { path: 'overrides.2.name', message: 'Another override has this name.' },
    ])
  })

  it('checks the days', () => {
    const errors = scheduleOverrideErrors([
      { ...CHRISTMAS, dates: { type: 'date', date: '' } },
      { ...CHRISTMAS, name: 'B', dates: { type: 'range', from: '2027-08-03', to: '2027-07-20' } },
      { ...CHRISTMAS, name: 'C', dates: { type: 'yearly', month: 2, day: 30 } },
      { ...CHRISTMAS, name: 'D', dates: { type: 'special_day', special_day: 'gone' } },
      { ...CHRISTMAS, name: 'E', dates: { type: 'special_day', special_day: '' } },
    ], CONTEXT)
    expect(errors.map(error => error.path)).toEqual(['overrides.0.dates', 'overrides.1.dates', 'overrides.2.dates', 'overrides.3.dates', 'overrides.4.dates'])
    expect(errors[1]!.message).toBe('The last day must not be before the first.')
    expect(errors[3]!.message).toBe('That special day no longer exists. Pick another.')
  })

  it('does not call a special day gone before the special days are known', () => {
    expect(scheduleOverrideErrors([{ ...CHRISTMAS, dates: { type: 'special_day', special_day: 'gone' } }], { ...CONTEXT, followables: null })).toEqual([])
  })

  it('checks the entries and their steps', () => {
    const errors = scheduleOverrideErrors([
      { ...CHRISTMAS, entries: [] },
      { ...CHRISTMAS, name: 'B', entries: [{ ...MORNING, from: '7am' }] },
      { ...CHRISTMAS, name: 'C', entries: [{ ...MORNING, action: { type: 'playlist', steps: [{ view: 'custom', seconds: 10 }] } }] },
    ], CONTEXT)
    expect(errors).toEqual([
      { path: 'overrides.0.entries', message: 'Add at least one entry.' },
      { path: 'overrides.1.entries.0.to', message: 'Give the start and end as 24-hour times, like 07:00 and 09:00.' },
      { path: 'overrides.2.entries.0.steps.0', message: 'A step lasts at least 30 seconds.' },
      { path: 'overrides.2.entries.0.steps.0', message: 'Pick a layout. There are none yet: add one on the Layouts tab.' },
    ])
  })

  it('names entries that overlap, an all-day one included', () => {
    const errors = scheduleOverrideErrors([{ ...CHRISTMAS, entries: [ALL_DAY_PHOTOS, MORNING] }, { ...HOLIDAY, entries: [NIGHT, { ...MORNING, from: '06:00', to: '08:00' }] }], CONTEXT)
    expect(errors).toEqual([
      { path: 'overrides.0.entries.1', message: '07:00–09:00 overlaps All day.' },
      { path: 'overrides.1.entries.1', message: '06:00–08:00 overlaps 23:00–07:30.' },
    ])
  })
})

describe('special-day dates', () => {
  it('follows a special day or every special day with a scene, from today to a year ahead', () => {
    const days = [specialDay('isla', 3, 4), specialDay('sam', 12, 20), specialDay('anniversary', 6, 1, null)]
    const overrides = [BIRTHDAYS, { ...BIRTHDAYS, id: 'isla-only', dates: { type: 'special_day' as const, special_day: 'isla' } }, CHRISTMAS]
    expect(scheduleOverrideDaysFrom(overrides, days, '2026-12-15')).toEqual({
      'birthdays': ['2026-12-20', '2027-03-04', '2027-12-20'],
      'isla-only': ['2027-03-04'],
    })
  })
})

describe('reach and the hidden mark', () => {
  it('counts the days ahead, and marks none hidden where each has its own days', () => {
    const reach = scheduleOverrideReach([CHRISTMAS, BIRTHDAYS], { birthdays: ['2027-03-04'] }, TZ, NOW)
    expect(reach.map(item => item.days)).toEqual([2, 1])
    expect(reach.every(item => !item.hidden)).toBe(true)
  })

  it('marks a lower "replace the day" that a higher one covers on every day', () => {
    const lower: Override = { ...CHRISTMAS, id: 'boxing', name: 'Christmas lunch', dates: { type: 'date', date: '2026-12-25' }, entries: [MORNING] }
    const reach = scheduleOverrideReach([HOLIDAY, lower], {}, TZ, NOW)
    expect(reach[1]).toEqual({ days: 1, hidden: true, hiddenBy: ['Holiday'] })
    // Moved above, it runs, and the holiday still has its other days.
    expect(scheduleOverrideReach([lower, HOLIDAY], {}, TZ, NOW).map(item => item.hidden)).toEqual([false, false])
  })

  it('does not mark an "on top" one under a partial "replace the day", but does under an all-day one', () => {
    const onTop: Override = { ...BIRTHDAYS, dates: { type: 'date', date: '2026-12-25' } }
    expect(scheduleOverrideReach([HOLIDAY, onTop], {}, TZ, NOW)[1]!.hidden).toBe(false)
    expect(scheduleOverrideReach([CHRISTMAS, onTop], {}, TZ, NOW)[1]).toEqual({ days: 1, hidden: true, hiddenBy: ['Christmas Day'] })
  })

  it('says when an override has no days ahead', () => {
    expect(scheduleOverrideReach([{ ...CHRISTMAS, dates: { type: 'date', date: '2025-12-25' } }], {}, TZ, NOW)[0]).toEqual({ days: 0, hidden: false, hiddenBy: [] })
  })
})

describe('the upcoming days', () => {
  it('lists the next two weeks that an override changes, the one in charge first', () => {
    const upcoming = upcomingOverrideDays([CHRISTMAS, HOLIDAY, BIRTHDAYS], { birthdays: ['2026-12-20', '2026-12-25'] }, TZ, NOW, [])
    expect(upcoming.map(day => day.date)).toEqual(['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28'])
    expect(upcoming[0]).toEqual({ date: '2026-12-20', label: 'Sun 20 Dec', lines: ['Birthdays on top: Agenda 2 min, 07:00–09:00'] })
    expect(upcoming[1]!.lines).toEqual(['Holiday replaces the day: Agenda 2 min, 08:00–22:00'])
    // Christmas Day runs all day, so neither the holiday nor the birthday shows.
    expect(upcoming[5]).toEqual({ date: '2026-12-25', label: 'Fri 25 Dec', lines: ['Christmas Day replaces the day: Photo frame 20 min, all day'] })
  })

  it('says today', () => {
    expect(upcomingOverrideDays([{ ...CHRISTMAS, dates: { type: 'date', date: '2026-12-15' } }], {}, TZ, NOW, [])[0]!.label).toBe('Today, Tue 15 Dec')
  })

  it('keeps an "on top" one under a partial "replace the day"', () => {
    const upcoming = upcomingOverrideDays([HOLIDAY, BIRTHDAYS], { birthdays: ['2026-12-22'] }, TZ, NOW, [])
    expect(upcoming.find(day => day.date === '2026-12-22')!.lines).toEqual(['Holiday replaces the day: Agenda 2 min, 08:00–22:00', 'Birthdays on top: Agenda 2 min, 07:00–09:00'])
  })
})
