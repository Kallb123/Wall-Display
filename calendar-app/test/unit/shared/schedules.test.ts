import { describe, expect, it } from 'vitest'
import {
  entryOverlaps, MAX_ENTRIES, MAX_STEPS, scheduleActionSchema, scheduleAt, scheduleDaysSchema, scheduleEntrySchema, scheduleSchema,
  scheduleStepSchema, screenTimetable, nextStepAnchor,
} from '../../../shared/schedules'
import type { ScheduleAt, ScheduleShape } from '../../../shared/schedules'

// The schedule model and its evaluator, in Europe/London (while the process
// itself runs in Auckland), with a few cases in UTC, Asia/Kolkata (a half-hour
// offset) and Australia/Sydney (southern-hemisphere clock changes). In 2026 the
// UK clocks go forward on Sunday 29 March (01:00 UTC) and back on Sunday
// 25 October (01:00 UTC). July is British Summer Time, an hour ahead of UTC.
// Monday 6 July 2026 is a Monday.

const TZ = 'Europe/London'
const ALL = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri'] as const

type Entry = ScheduleShape['entries'][number]

const at = (iso: string) => new Date(iso)
const iso = (date: Date | null | undefined) => date?.toISOString() ?? null

function playlist(from: string, to: string, days: readonly (typeof ALL)[number][], seconds: number[]): Entry {
  return { days, from, to, action: { type: 'playlist', steps: seconds.map(value => ({ view: 'agenda', seconds: value })) } }
}

function off(from: string, to: string, days: readonly (typeof ALL)[number][], wake?: boolean): Entry {
  return { days, from, to, action: wake === undefined ? { type: 'screen_off' } : { type: 'screen_off', wake_on_presence: wake } }
}

const validEntry = {
  days: ['mon'],
  from: '09:00',
  to: '10:00',
  action: { type: 'screen_off' },
}

function validSchedule(extra: Record<string, unknown> = {}) {
  return { id: 'kitchen', name: 'Kitchen', entries: [validEntry], ...extra }
}

function issuesOf(result: { success: boolean, error?: { issues: { path: PropertyKey[], message: string }[] } }) {
  return result.success ? [] : result.error!.issues
}

describe('scheduleDaysSchema', () => {
  it('puts the days in week order and drops repeats', () => {
    expect(scheduleDaysSchema.parse(['sun', 'mon', 'mon', 'wed'])).toEqual(['mon', 'wed', 'sun'])
    expect(scheduleDaysSchema.parse([...ALL].reverse())).toEqual([...ALL])
  })

  it('refuses an empty list and an unknown day', () => {
    expect(scheduleDaysSchema.safeParse([]).success).toBe(false)
    expect(scheduleDaysSchema.safeParse(['monday']).success).toBe(false)
  })
})

describe('scheduleStepSchema', () => {
  it('accepts a step of 30 seconds up to a day', () => {
    expect(scheduleStepSchema.safeParse({ view: 'agenda', seconds: 30 }).success).toBe(true)
    expect(scheduleStepSchema.safeParse({ view: 'agenda', seconds: 86400 }).success).toBe(true)
  })

  it('refuses seconds below 30, above 86400 and not whole', () => {
    expect(scheduleStepSchema.safeParse({ view: 'agenda', seconds: 29 }).success).toBe(false)
    expect(scheduleStepSchema.safeParse({ view: 'agenda', seconds: 86401 }).success).toBe(false)
    expect(scheduleStepSchema.safeParse({ view: 'agenda', seconds: 30.5 }).success).toBe(false)
    expect(scheduleStepSchema.safeParse({ view: 'agenda', seconds: '60' }).success).toBe(false)
  })

  it('refuses a view that does not exist', () => {
    expect(scheduleStepSchema.safeParse({ view: 'weather', seconds: 60 }).success).toBe(false)
  })

  it('needs a layout for the custom view', () => {
    const result = scheduleStepSchema.safeParse({ view: 'custom', seconds: 60 })
    expect(issuesOf(result).map(issue => issue.path)).toEqual([['layout']])
    expect(scheduleStepSchema.safeParse({ view: 'custom', layout: 'hallway', seconds: 60 }).success).toBe(true)
  })

  it('refuses a layout on any other view', () => {
    const result = scheduleStepSchema.safeParse({ view: 'month', layout: 'hallway', seconds: 60 })
    expect(issuesOf(result).map(issue => issue.path)).toEqual([['layout']])
  })

  it('refuses unknown keys', () => {
    expect(scheduleStepSchema.safeParse({ view: 'agenda', seconds: 60, colour: 'red' }).success).toBe(false)
  })
})

describe('scheduleActionSchema', () => {
  const step = { view: 'agenda', seconds: 60 }

  it('refuses a playlist of no steps and of 21 steps, and accepts 1 and 20', () => {
    expect(scheduleActionSchema.safeParse({ type: 'playlist', steps: [] }).success).toBe(false)
    expect(scheduleActionSchema.safeParse({ type: 'playlist', steps: Array.from({ length: MAX_STEPS + 1 }, () => step) }).success).toBe(false)
    expect(scheduleActionSchema.safeParse({ type: 'playlist', steps: [step] }).success).toBe(true)
    expect(scheduleActionSchema.safeParse({ type: 'playlist', steps: Array.from({ length: MAX_STEPS }, () => step) }).success).toBe(true)
  })

  it('defaults wake_on_presence to false for a screen_off', () => {
    expect(scheduleActionSchema.parse({ type: 'screen_off' })).toEqual({ type: 'screen_off', wake_on_presence: false })
    expect(scheduleActionSchema.parse({ type: 'screen_off', wake_on_presence: true })).toEqual({ type: 'screen_off', wake_on_presence: true })
  })

  it('refuses an unknown type and unknown keys', () => {
    expect(scheduleActionSchema.safeParse({ type: 'dim' }).success).toBe(false)
    expect(scheduleActionSchema.safeParse({ type: 'screen_off', loud: true }).success).toBe(false)
    expect(scheduleActionSchema.safeParse({ type: 'playlist', steps: [step], loop: true }).success).toBe(false)
  })
})

describe('scheduleEntrySchema', () => {
  it('normalises the days of a whole entry', () => {
    const entry = scheduleEntrySchema.parse({ ...validEntry, days: ['fri', 'mon', 'fri'] })
    expect(entry.days).toEqual(['mon', 'fri'])
    expect(entry.action).toEqual({ type: 'screen_off', wake_on_presence: false })
  })

  it('refuses a time that is not a 24-hour HH:MM', () => {
    for (const bad of ['24:00', '9:00', '12:60', '12:00:00', '', 'noon', '2400']) {
      expect(scheduleEntrySchema.safeParse({ ...validEntry, from: bad }).success, `from ${bad}`).toBe(false)
      expect(scheduleEntrySchema.safeParse({ ...validEntry, to: bad }).success, `to ${bad}`).toBe(false)
    }
    expect(scheduleEntrySchema.safeParse({ ...validEntry, from: '00:00', to: '23:59' }).success).toBe(true)
  })

  it('refuses from equal to to, on the to field', () => {
    const result = scheduleEntrySchema.safeParse({ ...validEntry, from: '09:00', to: '09:00' })
    expect(issuesOf(result).map(issue => issue.path)).toEqual([['to']])
  })

  it('accepts a window that runs past midnight', () => {
    expect(scheduleEntrySchema.safeParse({ ...validEntry, from: '22:00', to: '06:00' }).success).toBe(true)
  })

  it('refuses an empty days list and unknown keys', () => {
    expect(scheduleEntrySchema.safeParse({ ...validEntry, days: [] }).success).toBe(false)
    expect(scheduleEntrySchema.safeParse({ ...validEntry, colour: 'red' }).success).toBe(false)
  })
})

describe('scheduleSchema', () => {
  it('accepts a schedule and trims its name', () => {
    const parsed = scheduleSchema.parse(validSchedule({ name: '  Kitchen week  ' }))
    expect(parsed.name).toBe('Kitchen week')
    expect(parsed.entries).toHaveLength(1)
  })

  it('refuses an empty name, a name of spaces and a name of 61 characters; accepts 60', () => {
    expect(scheduleSchema.safeParse(validSchedule({ name: '' })).success).toBe(false)
    expect(scheduleSchema.safeParse(validSchedule({ name: '   ' })).success).toBe(false)
    expect(scheduleSchema.safeParse(validSchedule({ name: 'a'.repeat(61) })).success).toBe(false)
    expect(scheduleSchema.safeParse(validSchedule({ name: 'a'.repeat(60) })).success).toBe(true)
  })

  it('refuses an id that is not a slug', () => {
    expect(scheduleSchema.safeParse(validSchedule({ id: 'Kitchen Week' })).success).toBe(false)
  })

  it('refuses unknown keys', () => {
    expect(scheduleSchema.safeParse(validSchedule({ colour: 'red' })).success).toBe(false)
  })

  function spread(count: number): Entry[] {
    // One-hour windows on one day each, none touching another.
    return Array.from({ length: count }, (_, index) => off(`${String(Math.floor(index / 7) * 2).padStart(2, '0')}:00`, `${String(Math.floor(index / 7) * 2 + 1).padStart(2, '0')}:00`, [ALL[index % 7]!]))
  }

  it('accepts 50 entries and refuses 51', () => {
    expect(entryOverlaps(spread(MAX_ENTRIES + 1))).toEqual([])
    expect(scheduleSchema.safeParse(validSchedule({ entries: spread(MAX_ENTRIES) })).success).toBe(true)
    const result = scheduleSchema.safeParse(validSchedule({ entries: spread(MAX_ENTRIES + 1) }))
    expect(issuesOf(result).map(issue => issue.path)).toEqual([['entries']])
  })

  it('reports an overlap as an issue on the second entry', () => {
    const entries = [
      { ...validEntry, from: '09:00', to: '10:00' },
      { ...validEntry, from: '12:00', to: '13:00' },
      { ...validEntry, from: '09:30', to: '10:30' },
    ]
    const issues = issuesOf(scheduleSchema.safeParse(validSchedule({ entries })))
    expect(issues).toHaveLength(1)
    expect(issues[0]!.path).toEqual(['entries', 2])
    expect(issues[0]!.message).toBe('overlaps entry 1 on mon (entries on the same day may not overlap)')
  })

  it('accepts back-to-back windows', () => {
    const entries = [
      { ...validEntry, from: '09:00', to: '10:00' },
      { ...validEntry, from: '10:00', to: '11:00' },
    ]
    expect(scheduleSchema.safeParse(validSchedule({ entries })).success).toBe(true)
  })
})

describe('entryOverlaps', () => {
  it('finds none for back-to-back windows', () => {
    expect(entryOverlaps([off('09:00', '10:00', ALL), off('10:00', '11:00', ALL)])).toEqual([])
  })

  it('finds none for back-to-back windows through midnight', () => {
    expect(entryOverlaps([off('22:00', '00:00', ['mon']), off('00:00', '06:00', ['tue'])])).toEqual([])
  })

  it('finds an overlap on the same day', () => {
    expect(entryOverlaps([off('09:00', '10:00', ['tue']), off('09:59', '11:00', ['tue'])])).toEqual([{ first: 0, second: 1, day: 'tue' }])
  })

  it('finds one window inside another', () => {
    expect(entryOverlaps([off('08:00', '12:00', ['wed']), off('09:00', '10:00', ['wed'])])).toEqual([{ first: 0, second: 1, day: 'wed' }])
  })

  it('finds none when the windows share no weekday', () => {
    expect(entryOverlaps([off('09:00', '10:00', ['mon', 'wed']), off('09:00', '10:00', ['tue', 'thu'])])).toEqual([])
  })

  it('finds an overlap only on the shared weekday, and names it', () => {
    expect(entryOverlaps([off('09:00', '10:00', ['mon', 'thu']), off('09:30', '10:30', ['thu', 'fri'])])).toEqual([{ first: 0, second: 1, day: 'thu' }])
  })

  it('finds a past-midnight window clashing with the next morning, naming the day the clash starts', () => {
    const night = off('22:00', '06:00', ['fri'])
    const morning = playlist('05:00', '07:00', ['sat'], [60])
    expect(entryOverlaps([night, morning])).toEqual([{ first: 0, second: 1, day: 'sat' }])
    // On any other day of the week the morning window is clear of it.
    expect(entryOverlaps([night, playlist('05:00', '07:00', ['sun'], [60])])).toEqual([])
    expect(entryOverlaps([night, playlist('05:00', '07:00', ['fri'], [60])])).toEqual([])
  })

  it('finds a Sunday night wrapping into Monday morning clashing with a Monday entry', () => {
    const night = off('22:00', '06:00', ['sun'])
    const monday = playlist('05:00', '07:00', ['mon'], [60])
    expect(entryOverlaps([night, monday])).toEqual([{ first: 0, second: 1, day: 'mon' }])
    expect(entryOverlaps([monday, night])).toEqual([{ first: 0, second: 1, day: 'mon' }])
    expect(entryOverlaps([night, playlist('06:00', '07:00', ['mon'], [60])])).toEqual([])
  })

  it('finds two wrapping windows clashing the evening they start', () => {
    expect(entryOverlaps([off('22:00', '06:00', ['sat']), off('23:00', '01:00', ['sat'])])).toEqual([{ first: 0, second: 1, day: 'sat' }])
  })

  it('reports each pair once, at the first clash of the week, with first before second', () => {
    const entries = [off('09:00', '10:00', ALL), off('09:30', '10:30', ALL), off('09:45', '09:50', ['fri'])]
    expect(entryOverlaps(entries)).toEqual([
      { first: 0, second: 1, day: 'mon' },
      { first: 0, second: 2, day: 'fri' },
      { first: 1, second: 2, day: 'fri' },
    ])
  })

  it('finds none for no entries or one', () => {
    expect(entryOverlaps([])).toEqual([])
    expect(entryOverlaps([off('09:00', '10:00', ALL)])).toEqual([])
  })
})

describe('scheduleAt: gaps', () => {
  const week: ScheduleShape = { entries: [playlist('06:30', '09:00', WEEKDAYS, [300, 120])] }

  it('answers null in a gap, with the next window start as the next change', () => {
    // Monday 6 July 05:00 BST, an hour and a half before the window opens at 06:30 BST.
    const answer = scheduleAt(week, TZ, at('2026-07-06T04:00:00Z'))
    expect(answer).toEqual({
      override: null, entry: null, kind: null, window: null, step: null, step_started_at: null, paused: false,
      next_change_at: at('2026-07-06T05:30:00Z'),
    })
  })

  it('looks past the weekend to Monday from Friday afternoon', () => {
    // Friday 10 July 10:00 BST: the next window opens on Monday 13 July at 06:30 BST.
    const answer = scheduleAt(week, TZ, at('2026-07-10T09:00:00Z'))
    expect(answer.entry).toBeNull()
    expect(iso(answer.next_change_at)).toBe('2026-07-13T05:30:00.000Z')
  })

  it('answers everything null for a schedule with no entries', () => {
    expect(scheduleAt({ entries: [] }, TZ, at('2026-07-06T04:00:00Z'))).toEqual({
      override: null, entry: null, kind: null, window: null, step: null, step_started_at: null, paused: false, next_change_at: null,
    })
  })

  it('still reports a pause ending in a schedule with no entries', () => {
    const answer = scheduleAt({ entries: [] }, TZ, at('2026-07-06T04:00:00Z'), { paused_until: at('2026-07-06T04:30:00Z') })
    expect(answer.paused).toBe(true)
    expect(iso(answer.next_change_at)).toBe('2026-07-06T04:30:00.000Z')
  })
})

describe('scheduleAt: playlist steps', () => {
  // 06:30 to 09:00 BST on weekdays, steps of 300 s then 120 s: a 7-minute cycle.
  const week: ScheduleShape = { entries: [playlist('06:30', '09:00', WEEKDAYS, [300, 120])] }
  const answerAt = (instant: string) => scheduleAt(week, TZ, at(instant))

  it('shows step 0 when the window opens', () => {
    const answer = answerAt('2026-07-06T05:30:00Z') // 06:30 BST
    expect(answer.entry).toBe(0)
    expect(answer.kind).toBe('playlist')
    expect(answer.step).toBe(0)
    expect(iso(answer.step_started_at)).toBe('2026-07-06T05:30:00.000Z')
    expect(iso(answer.window?.start)).toBe('2026-07-06T05:30:00.000Z')
    expect(iso(answer.window?.end)).toBe('2026-07-06T08:00:00.000Z')
    expect(iso(answer.next_change_at)).toBe('2026-07-06T05:35:00.000Z')
  })

  it('moves to step 1 after 300 seconds', () => {
    const answer = answerAt('2026-07-06T05:35:00Z') // 06:35
    expect(answer.step).toBe(1)
    expect(iso(answer.step_started_at)).toBe('2026-07-06T05:35:00.000Z')
    expect(iso(answer.next_change_at)).toBe('2026-07-06T05:37:00.000Z')
  })

  it('stays on step 0 until the last millisecond of it', () => {
    const answer = answerAt('2026-07-06T05:34:59.999Z')
    expect(answer.step).toBe(0)
    expect(iso(answer.next_change_at)).toBe('2026-07-06T05:35:00.000Z')
  })

  it('goes round to step 0 again after the cycle', () => {
    const answer = answerAt('2026-07-06T05:37:00Z') // 06:37
    expect(answer.step).toBe(0)
    expect(iso(answer.step_started_at)).toBe('2026-07-06T05:37:00.000Z')
    expect(iso(answer.next_change_at)).toBe('2026-07-06T05:42:00.000Z')
  })

  it('works out 07:13 from the window start: 43 minutes is 6 whole cycles and a minute', () => {
    const answer = answerAt('2026-07-06T06:13:00Z') // 07:13
    expect(answer.step).toBe(0)
    expect(iso(answer.step_started_at)).toBe('2026-07-06T06:12:00.000Z')
    expect(iso(answer.next_change_at)).toBe('2026-07-06T06:17:00.000Z')
  })

  it('works out the second step late in the cycle', () => {
    const answer = answerAt('2026-07-06T06:18:30Z') // 07:18:30, 48.5 min in: 6 cycles (42 min) and 6.5 min, so step 1
    expect(answer.step).toBe(1)
    expect(iso(answer.step_started_at)).toBe('2026-07-06T06:17:00.000Z')
    expect(iso(answer.next_change_at)).toBe('2026-07-06T06:19:00.000Z')
  })

  it('reports the window end when it comes before the next step change', () => {
    const short: ScheduleShape = { entries: [playlist('06:30', '06:36', ALL, [300, 120])] }
    const answer = scheduleAt(short, TZ, at('2026-07-06T05:35:00Z'))
    expect(answer.step).toBe(1)
    // Step 1 would run to 06:37; the window closes at 06:36.
    expect(iso(answer.next_change_at)).toBe('2026-07-06T05:36:00.000Z')
  })

  it('reports the step change when it comes before the window end', () => {
    const short: ScheduleShape = { entries: [playlist('06:30', '06:36', ALL, [300, 120])] }
    expect(iso(scheduleAt(short, TZ, at('2026-07-06T05:31:00Z')).next_change_at)).toBe('2026-07-06T05:35:00.000Z')
  })

  it('has no step change for a one-step playlist: the next change is the window end', () => {
    const single: ScheduleShape = { entries: [playlist('06:30', '09:00', ALL, [600])] }
    const answer = scheduleAt(single, TZ, at('2026-07-06T06:00:00Z')) // 07:00 BST
    expect(answer.step).toBe(0)
    // Up since the window opened at 06:30 BST, not since the last 600 s mark.
    expect(iso(answer.step_started_at)).toBe('2026-07-06T05:30:00.000Z')
    expect(iso(answer.next_change_at)).toBe('2026-07-06T08:00:00.000Z')
  })

  it('includes the window start and excludes its end', () => {
    expect(answerAt('2026-07-06T05:29:59.999Z').entry).toBeNull()
    expect(answerAt('2026-07-06T05:30:00Z').entry).toBe(0)
    expect(answerAt('2026-07-06T07:59:59.999Z').entry).toBe(0)
    const end = answerAt('2026-07-06T08:00:00Z') // 09:00 BST
    expect(end.entry).toBeNull()
    expect(end.step).toBeNull()
    expect(end.step_started_at).toBeNull()
  })

  it('does not open a weekday window on the weekend', () => {
    // Saturday 11 July 07:00 BST.
    expect(answerAt('2026-07-11T06:00:00Z').entry).toBeNull()
  })
})

describe('scheduleAt: in other zones', () => {
  it('reads a window in UTC', () => {
    const utc: ScheduleShape = { entries: [playlist('06:30', '09:00', ['mon'], [300, 120])] }
    const answer = scheduleAt(utc, 'UTC', at('2026-07-06T07:13:00Z'))
    expect(answer.step).toBe(0)
    expect(iso(answer.step_started_at)).toBe('2026-07-06T07:12:00.000Z')
    expect(iso(answer.window?.start)).toBe('2026-07-06T06:30:00.000Z')
    expect(iso(answer.next_change_at)).toBe('2026-07-06T07:17:00.000Z')
  })

  it('reads a window in a zone with a half-hour offset', () => {
    // Asia/Kolkata is UTC+5:30: 06:30 there is 01:00 UTC.
    const kolkata: ScheduleShape = { entries: [playlist('06:30', '09:00', ['mon'], [300, 120])] }
    const answer = scheduleAt(kolkata, 'Asia/Kolkata', at('2026-07-06T01:36:00Z'))
    expect(iso(answer.window?.start)).toBe('2026-07-06T01:00:00.000Z')
    expect(iso(answer.window?.end)).toBe('2026-07-06T03:30:00.000Z')
    // 36 minutes in: 5 cycles (35 min) and a minute.
    expect(answer.step).toBe(0)
    expect(iso(answer.step_started_at)).toBe('2026-07-06T01:35:00.000Z')
    expect(scheduleAt(kolkata, 'Asia/Kolkata', at('2026-07-05T23:59:00Z')).entry).toBeNull()
  })

  it('counts real hours through Sydney\'s spring-forward night', () => {
    // Sunday 4 October 2026: 02:00 AEST jumps to 03:00 AEDT. 00:00 to 06:00 is 5 real hours,
    // from 14:00 UTC on Saturday 3 October to 19:00 UTC.
    const sydney: ScheduleShape = { entries: [playlist('00:00', '06:00', ['sun'], [3600, 3600])] }
    const answer = scheduleAt(sydney, 'Australia/Sydney', at('2026-10-03T16:30:00Z'))
    expect(iso(answer.window?.start)).toBe('2026-10-03T14:00:00.000Z')
    expect(iso(answer.window?.end)).toBe('2026-10-03T19:00:00.000Z')
    // 2.5 real hours in: step 0, started at 16:00 UTC.
    expect(answer.step).toBe(0)
    expect(iso(answer.step_started_at)).toBe('2026-10-03T16:00:00.000Z')
    expect(iso(answer.next_change_at)).toBe('2026-10-03T17:00:00.000Z')
    // The last real hour (18:00 to 19:00 UTC) is step 0 again, and the window then ends.
    const last = scheduleAt(sydney, 'Australia/Sydney', at('2026-10-03T18:30:00Z'))
    expect(last.step).toBe(0)
    expect(iso(last.step_started_at)).toBe('2026-10-03T18:00:00.000Z')
    expect(iso(last.next_change_at)).toBe('2026-10-03T19:00:00.000Z')
  })

  it('reads Sydney\'s window in AEST in winter', () => {
    const sydney: ScheduleShape = { entries: [playlist('09:00', '10:00', ['mon'], [600])] }
    const answer = scheduleAt(sydney, 'Australia/Sydney', at('2026-07-05T23:30:00Z')) // Monday 6 July 09:30 AEST
    expect(iso(answer.window?.start)).toBe('2026-07-05T23:00:00.000Z')
    expect(answer.entry).toBe(0)
  })
})

describe('scheduleAt: screen off', () => {
  const night: ScheduleShape = { entries: [off('22:30', '06:30', ALL, true)] }

  it('reports kind screen_off with no step', () => {
    const answer = scheduleAt(night, TZ, at('2026-07-06T22:00:00Z')) // 23:00 BST
    expect(answer.entry).toBe(0)
    expect(answer.kind).toBe('screen_off')
    expect(answer.step).toBeNull()
    expect(answer.step_started_at).toBeNull()
    expect(iso(answer.window?.start)).toBe('2026-07-06T21:30:00.000Z')
    expect(iso(answer.window?.end)).toBe('2026-07-07T05:30:00.000Z')
    expect(iso(answer.next_change_at)).toBe('2026-07-07T05:30:00.000Z')
  })

  it('treats a missing wake flag the same way', () => {
    const plain: ScheduleShape = { entries: [off('22:30', '06:30', ALL)] }
    expect(scheduleAt(plain, TZ, at('2026-07-06T22:00:00Z')).kind).toBe('screen_off')
  })
})

describe('scheduleAt: past midnight', () => {
  const friday: ScheduleShape = { entries: [off('22:00', '06:00', ['fri'])] }

  it('is in force on Saturday at 03:00, in the window that started on Friday', () => {
    // Saturday 11 July 03:00 BST.
    const answer = scheduleAt(friday, TZ, at('2026-07-11T02:00:00Z'))
    expect(answer.entry).toBe(0)
    expect(iso(answer.window?.start)).toBe('2026-07-10T21:00:00.000Z')
    expect(iso(answer.window?.end)).toBe('2026-07-11T05:00:00.000Z')
    expect(iso(answer.next_change_at)).toBe('2026-07-11T05:00:00.000Z')
  })

  it('is not in force on Friday at 21:59, and starts at 22:00', () => {
    const before = scheduleAt(friday, TZ, at('2026-07-10T20:59:00Z')) // 21:59 BST
    expect(before.entry).toBeNull()
    expect(iso(before.next_change_at)).toBe('2026-07-10T21:00:00.000Z')
    expect(scheduleAt(friday, TZ, at('2026-07-10T21:00:00Z')).entry).toBe(0)
  })

  it('is over on Saturday at 06:00', () => {
    const after = scheduleAt(friday, TZ, at('2026-07-11T05:00:00Z'))
    expect(after.entry).toBeNull()
    // The next Friday.
    expect(iso(after.next_change_at)).toBe('2026-07-17T21:00:00.000Z')
  })

  it('is not in force on Saturday night: days names the start day', () => {
    expect(scheduleAt(friday, TZ, at('2026-07-11T22:30:00Z')).entry).toBeNull()
    // Thursday night into Friday morning is not a window either.
    expect(scheduleAt(friday, TZ, at('2026-07-09T22:30:00Z')).entry).toBeNull()
  })

  it('runs a Sunday night into Monday morning, across the week\'s end', () => {
    const sunday: ScheduleShape = { entries: [off('22:00', '06:00', ['sun'])] }
    const answer = scheduleAt(sunday, TZ, at('2026-07-13T02:00:00Z')) // Monday 13 July 03:00 BST
    expect(answer.entry).toBe(0)
    expect(iso(answer.window?.start)).toBe('2026-07-12T21:00:00.000Z')
  })
})

describe('scheduleAt: overlapping entries', () => {
  // The schema forbids this, but the evaluator must still be deterministic.
  const clash: ScheduleShape = { entries: [playlist('09:00', '11:00', ALL, [60]), off('10:00', '12:00', ALL)] }

  it('lets the first entry in list order win', () => {
    const answer = scheduleAt(clash, 'UTC', at('2026-07-06T10:30:00Z'))
    expect(answer.entry).toBe(0)
    expect(answer.kind).toBe('playlist')
  })

  it('lets the later entry show once the first has ended', () => {
    const answer = scheduleAt(clash, 'UTC', at('2026-07-06T11:30:00Z'))
    expect(answer.entry).toBe(1)
    expect(answer.kind).toBe('screen_off')
  })

  it('still reports the later entry\'s start as a change', () => {
    const answer = scheduleAt(clash, 'UTC', at('2026-07-06T09:30:00Z'))
    expect(answer.entry).toBe(0)
    // Step changes are a minute apart, but a one-step playlist has none; the next change is 10:00.
    expect(iso(answer.next_change_at)).toBe('2026-07-06T10:00:00.000Z')
  })

  it('does not depend on the order the windows are found in', () => {
    const swapped: ScheduleShape = { entries: [clash.entries[1]!, clash.entries[0]!] }
    expect(scheduleAt(swapped, 'UTC', at('2026-07-06T10:30:00Z')).entry).toBe(0)
    expect(scheduleAt(swapped, 'UTC', at('2026-07-06T10:30:00Z')).kind).toBe('screen_off')
  })
})

describe('scheduleAt: anchor', () => {
  // 06:30 to 09:00 BST, steps 300 s and 120 s, window opening at 05:30 UTC.
  const week: ScheduleShape = { entries: [playlist('06:30', '09:00', ALL, [300, 120])] }
  const OPENED = at('2026-07-06T05:30:00Z')
  const anchor = (when: string, windowStart: Date = OPENED) => ({ anchor: { window_start: windowStart, at: at(when) } })

  it('restarts the cycle from an anchor inside the window', () => {
    // Anchor 07:00 BST (06:00 UTC), asked at 07:03 BST: three minutes in, step 0.
    const early = scheduleAt(week, TZ, at('2026-07-06T06:03:00Z'), anchor('2026-07-06T06:00:00Z'))
    expect(early.step).toBe(0)
    expect(iso(early.step_started_at)).toBe('2026-07-06T06:00:00.000Z')
    expect(iso(early.next_change_at)).toBe('2026-07-06T06:05:00.000Z')
    // Six minutes in: step 1, started at 07:05.
    const later = scheduleAt(week, TZ, at('2026-07-06T06:06:00Z'), anchor('2026-07-06T06:00:00Z'))
    expect(later.step).toBe(1)
    expect(iso(later.step_started_at)).toBe('2026-07-06T06:05:00.000Z')
    expect(iso(later.next_change_at)).toBe('2026-07-06T06:07:00.000Z')
  })

  it('differs from the window\'s own cycle, so the anchor really counts', () => {
    // Without an anchor, 07:06 BST is 36 minutes in: 5 cycles and a minute, step 0.
    expect(scheduleAt(week, TZ, at('2026-07-06T06:06:00Z')).step).toBe(0)
  })

  it('accepts an anchor at the window start, before it, or at the instant', () => {
    expect(scheduleAt(week, TZ, at('2026-07-06T05:36:00Z'), anchor('2026-07-06T05:30:00Z')).step).toBe(1)
    // Before the window opened: one minute after opening, counted from five minutes before it, is six minutes in.
    expect(scheduleAt(week, TZ, at('2026-07-06T05:31:00Z'), anchor('2026-07-06T05:25:00Z')).step).toBe(1)
    const atInstant = scheduleAt(week, TZ, at('2026-07-06T06:06:00Z'), anchor('2026-07-06T06:06:00Z'))
    expect(atInstant.step).toBe(0)
    expect(iso(atInstant.step_started_at)).toBe('2026-07-06T06:06:00.000Z')
  })

  it('ignores an anchor that belongs to another window', () => {
    // The anchor was set in the previous day's window.
    expect(scheduleAt(week, TZ, at('2026-07-06T06:06:00Z'), anchor('2026-07-05T06:00:00Z', at('2026-07-05T05:30:00Z'))))
      .toEqual(scheduleAt(week, TZ, at('2026-07-06T06:06:00Z')))
  })

  it('ignores an anchor after the instant', () => {
    const answer = scheduleAt(week, TZ, at('2026-07-06T06:06:00Z'), anchor('2026-07-06T06:30:00Z'))
    expect(answer).toEqual(scheduleAt(week, TZ, at('2026-07-06T06:06:00Z')))
  })

  it('ignores a null anchor', () => {
    expect(scheduleAt(week, TZ, at('2026-07-06T06:06:00Z'), { anchor: null })).toEqual(scheduleAt(week, TZ, at('2026-07-06T06:06:00Z')))
  })
})

describe('nextStepAnchor', () => {
  const week: ScheduleShape = { entries: [playlist('06:30', '09:00', ALL, [300, 120, 600])] }

  it('starts the next step now, and goes round from the last to the first', () => {
    // 06:31 BST: step 0. The next step is 1, which starts 300 s into the cycle.
    const now = at('2026-07-06T05:31:00Z')
    const first = nextStepAnchor(week, TZ, now)!
    expect(iso(first.window_start)).toBe('2026-07-06T05:30:00.000Z')
    expect(iso(first.at)).toBe('2026-07-06T05:26:00.000Z')
    const moved = scheduleAt(week, TZ, now, { anchor: first })
    expect(moved.step).toBe(1)
    expect(iso(moved.step_started_at)).toBe(now.toISOString())
    // Twice more: step 2, then round to step 0.
    const second = nextStepAnchor(week, TZ, now, { anchor: first })!
    expect(scheduleAt(week, TZ, now, { anchor: second }).step).toBe(2)
    const third = nextStepAnchor(week, TZ, now, { anchor: second })!
    const round = scheduleAt(week, TZ, now, { anchor: third })
    expect(round.step).toBe(0)
    expect(iso(round.step_started_at)).toBe(now.toISOString())
  })

  it('is null in a gap, on a screen-off entry and for a one-step playlist', () => {
    expect(nextStepAnchor(week, TZ, at('2026-07-06T12:00:00Z'))).toBeNull()
    expect(nextStepAnchor({ entries: [off('06:30', '09:00', ALL)] }, TZ, at('2026-07-06T06:00:00Z'))).toBeNull()
    expect(nextStepAnchor({ entries: [playlist('06:30', '09:00', ALL, [600])] }, TZ, at('2026-07-06T06:00:00Z'))).toBeNull()
  })
})

describe('scheduleAt: pausing', () => {
  // The 06:30 BST window; at 07:01 BST (06:01 UTC) step 0 started 06:58 UTC runs to 07:03 UTC.
  const week: ScheduleShape = { entries: [playlist('06:30', '09:00', ALL, [300, 120])] }
  const now = at('2026-07-06T06:01:00Z')

  it('is paused while paused_until is ahead, and the next change is no later than it', () => {
    const soon = scheduleAt(week, TZ, now, { paused_until: at('2026-07-06T06:02:00Z') })
    expect(soon.paused).toBe(true)
    expect(iso(soon.next_change_at)).toBe('2026-07-06T06:02:00.000Z')
    // The entry and step are worked out all the same.
    expect(soon.entry).toBe(0)
    expect(soon.step).toBe(0)
    expect(iso(soon.step_started_at)).toBe('2026-07-06T05:58:00.000Z')
  })

  it('keeps the step change as the next change when it comes before the pause ends', () => {
    const answer = scheduleAt(week, TZ, now, { paused_until: at('2026-07-06T06:30:00Z') })
    expect(answer.paused).toBe(true)
    expect(iso(answer.next_change_at)).toBe('2026-07-06T06:03:00.000Z')
  })

  it('is not paused when paused_until is in the past, and does not consider it', () => {
    const answer = scheduleAt(week, TZ, now, { paused_until: at('2026-07-06T05:00:00Z') })
    expect(answer.paused).toBe(false)
    expect(iso(answer.next_change_at)).toBe('2026-07-06T06:03:00.000Z')
  })

  it('is not paused at the very instant paused_until arrives', () => {
    const answer = scheduleAt(week, TZ, now, { paused_until: now })
    expect(answer.paused).toBe(false)
    expect(iso(answer.next_change_at)).toBe('2026-07-06T06:03:00.000Z')
  })

  it('is not paused for a null paused_until', () => {
    expect(scheduleAt(week, TZ, now, { paused_until: null }).paused).toBe(false)
  })
})

describe('scheduleAt: clock changes', () => {
  it('counts real elapsed time through the spring-forward night', () => {
    // Sunday 29 March 2026: 01:00 GMT jumps to 02:00 BST. 00:00 to 04:00 is 3 real hours,
    // from 00:00 UTC to 03:00 UTC.
    const spring: ScheduleShape = { entries: [playlist('00:00', '04:00', ['sun'], [3600, 3600])] }
    const first = scheduleAt(spring, TZ, at('2026-03-29T00:30:00Z'))
    expect(iso(first.window?.start)).toBe('2026-03-29T00:00:00.000Z')
    expect(iso(first.window?.end)).toBe('2026-03-29T03:00:00.000Z')
    expect(first.step).toBe(0)
    expect(iso(first.next_change_at)).toBe('2026-03-29T01:00:00.000Z')
    // 01:00 UTC reads 02:00 BST on the wall; only an hour has passed, so step 1 begins.
    const second = scheduleAt(spring, TZ, at('2026-03-29T01:00:00Z'))
    expect(second.step).toBe(1)
    expect(iso(second.step_started_at)).toBe('2026-03-29T01:00:00.000Z')
    expect(iso(second.next_change_at)).toBe('2026-03-29T02:00:00.000Z')
    // 02:30 UTC is 03:30 BST: two and a half real hours in, so step 0 again, and the window ends at 03:00 UTC.
    const third = scheduleAt(spring, TZ, at('2026-03-29T02:30:00Z'))
    expect(third.step).toBe(0)
    expect(iso(third.step_started_at)).toBe('2026-03-29T02:00:00.000Z')
    expect(iso(third.next_change_at)).toBe('2026-03-29T03:00:00.000Z')
    // 04:00 BST is 03:00 UTC: the window is over.
    expect(scheduleAt(spring, TZ, at('2026-03-29T03:00:00Z')).entry).toBeNull()
    expect(scheduleAt(spring, TZ, at('2026-03-29T02:59:59.999Z')).entry).toBe(0)
  })

  it('counts real elapsed time through the fall-back night', () => {
    // Sunday 25 October 2026: 02:00 BST falls back to 01:00 GMT. 00:00 to 04:00 is 5 real hours,
    // from 23:00 UTC on the 24th to 04:00 UTC.
    const autumn: ScheduleShape = { entries: [playlist('00:00', '04:00', ['sun'], [3600, 3600])] }
    const start = scheduleAt(autumn, TZ, at('2026-10-24T23:00:00Z'))
    expect(iso(start.window?.start)).toBe('2026-10-24T23:00:00.000Z')
    expect(iso(start.window?.end)).toBe('2026-10-25T04:00:00.000Z')
    expect(start.step).toBe(0)
    // 00:30 UTC reads 01:30 GMT, the second time the wall shows it: 1.5 real hours in, step 1 from 00:00 UTC.
    const repeated = scheduleAt(autumn, TZ, at('2026-10-25T00:30:00Z'))
    expect(repeated.step).toBe(1)
    expect(iso(repeated.step_started_at)).toBe('2026-10-25T00:00:00.000Z')
    expect(iso(repeated.next_change_at)).toBe('2026-10-25T01:00:00.000Z')
    // 03:30 UTC is 03:30 GMT: 4.5 real hours in, step 0 again from 03:00 UTC.
    const late = scheduleAt(autumn, TZ, at('2026-10-25T03:30:00Z'))
    expect(late.step).toBe(0)
    expect(iso(late.step_started_at)).toBe('2026-10-25T03:00:00.000Z')
    expect(iso(late.next_change_at)).toBe('2026-10-25T04:00:00.000Z')
    expect(scheduleAt(autumn, TZ, at('2026-10-25T04:00:00Z')).entry).toBeNull()
  })

  it('starts a window whose start time is skipped at the end of the gap', () => {
    // 01:30 does not exist on 29 March 2026; the window starts at 02:30 BST, which is 01:30 UTC.
    const skipped: ScheduleShape = { entries: [playlist('01:30', '03:30', ['sun'], [600])] }
    expect(scheduleAt(skipped, TZ, at('2026-03-29T01:29:59.999Z')).entry).toBeNull()
    const answer = scheduleAt(skipped, TZ, at('2026-03-29T01:30:00Z'))
    expect(answer.entry).toBe(0)
    expect(iso(answer.window?.start)).toBe('2026-03-29T01:30:00.000Z')
    expect(iso(answer.window?.end)).toBe('2026-03-29T02:30:00.000Z')
    expect(iso(answer.next_change_at)).toBe('2026-03-29T02:30:00.000Z')
  })

  it('reads a window in the repeated hour as the first time through', () => {
    // 01:30 on 25 October 2026 is 00:30 UTC (BST) and again 01:30 UTC (GMT); the window starts the first time.
    const repeated: ScheduleShape = { entries: [off('01:30', '03:00', ['sun'])] }
    const answer = scheduleAt(repeated, TZ, at('2026-10-25T00:30:00Z'))
    expect(answer.entry).toBe(0)
    expect(iso(answer.window?.start)).toBe('2026-10-25T00:30:00.000Z')
    expect(iso(answer.window?.end)).toBe('2026-10-25T03:00:00.000Z')
  })
})

describe('scheduleAt: agreement between the answer and next_change_at', () => {
  // Several entries, with wraps and different step lengths, on a summer week.
  const week: ScheduleShape = {
    entries: [
      off('22:30', '06:30', ALL),
      playlist('06:30', '09:00', WEEKDAYS, [300, 120]),
      playlist('09:00', '12:00', ALL, [1800, 3600, 600]),
      playlist('12:00', '14:00', ['sat', 'sun'], [600]),
    ],
  }

  const key = (answer: ScheduleAt) => [answer.entry, answer.kind, answer.step, answer.paused]

  function walk(run: Parameters<typeof scheduleAt>[3], from: string) {
    const end = at(from).getTime() + 2 * 24 * 60 * 60 * 1000
    let previous = scheduleAt(week, TZ, at(from), run)
    let changes = 0
    while (previous.next_change_at && previous.next_change_at.getTime() < end) {
      const change = previous.next_change_at
      // Just before the change nothing is different.
      expect(scheduleAt(week, TZ, new Date(change.getTime() - 1), run), `just before ${change.toISOString()}`).toEqual(previous)
      // At the change something is.
      const next = scheduleAt(week, TZ, change, run)
      expect(key(next), `at ${change.toISOString()}`).not.toEqual(key(previous))
      previous = next
      changes++
    }
    return changes
  }

  it('changes at every reported change and at no other instant, from Friday evening over a weekend', () => {
    // Friday 10 July 2026 from 18:00 UTC to Sunday 12 July.
    const changes = walk({}, '2026-07-10T18:00:00Z')
    expect(changes).toBeGreaterThan(10)
  })

  it('changes at every reported change from a Sunday night into Monday morning', () => {
    expect(walk({}, '2026-07-12T20:00:00Z')).toBeGreaterThan(50)
  })

  it('agrees through the spring-forward weekend', () => {
    expect(walk({}, '2026-03-28T12:00:00Z')).toBeGreaterThan(50)
  })

  it('agrees through the fall-back weekend', () => {
    expect(walk({}, '2026-10-24T12:00:00Z')).toBeGreaterThan(50)
  })

  it('agrees with a pause in the middle of it', () => {
    // Paused until Saturday 11 July 07:00 UTC, over the night.
    const run = { paused_until: at('2026-07-11T07:00:00Z') }
    const from = '2026-07-10T18:00:00Z'
    const start = scheduleAt(week, TZ, at(from), run)
    expect(start.paused).toBe(true)
    expect(walk(run, from)).toBeGreaterThan(10)
    expect(scheduleAt(week, TZ, at('2026-07-11T07:00:00Z'), run).paused).toBe(false)
    expect(scheduleAt(week, TZ, at('2026-07-11T06:59:59.999Z'), run).paused).toBe(true)
  })

  it('agrees in a different zone', () => {
    const sydney = (instant: Date) => scheduleAt(week, 'Australia/Sydney', instant)
    let previous = sydney(at('2026-10-03T00:00:00Z'))
    const end = at('2026-10-05T00:00:00Z').getTime()
    let changes = 0
    while (previous.next_change_at && previous.next_change_at.getTime() < end) {
      const change = previous.next_change_at
      expect(sydney(new Date(change.getTime() - 1))).toEqual(previous)
      const next = sydney(change)
      expect(key(next)).not.toEqual(key(previous))
      previous = next
      changes++
    }
    expect(changes).toBeGreaterThan(50)
  })
})

describe('screenTimetable', () => {
  const night = off('22:30', '06:30', ALL)
  const rows = (windows: ReturnType<typeof screenTimetable>) => windows.map(w => [iso(w.start), iso(w.end), w.wake_on_presence])

  it('lists only the screen_off entries', () => {
    const schedule: ScheduleShape = { entries: [playlist('06:30', '09:00', ALL, [300]), night] }
    expect(rows(screenTimetable(schedule, TZ, at('2026-07-10T12:00:00Z'), 1))).toEqual([
      ['2026-07-10T21:30:00.000Z', '2026-07-11T05:30:00.000Z', false],
    ])
    expect(screenTimetable({ entries: [playlist('06:30', '09:00', ALL, [300])] }, TZ, at('2026-07-10T12:00:00Z'), 3)).toEqual([])
    expect(screenTimetable({ entries: [] }, TZ, at('2026-07-10T12:00:00Z'), 3)).toEqual([])
  })

  it('lists the windows over the days asked, in UTC instants', () => {
    // Friday 10 July 13:00 BST for two days: Friday and Saturday nights; Sunday night starts after.
    expect(rows(screenTimetable({ entries: [night] }, TZ, at('2026-07-10T12:00:00Z'), 2))).toEqual([
      ['2026-07-10T21:30:00.000Z', '2026-07-11T05:30:00.000Z', false],
      ['2026-07-11T21:30:00.000Z', '2026-07-12T05:30:00.000Z', false],
    ])
  })

  it('keeps the real start of a window that is already open', () => {
    // Saturday 11 July 04:00 BST: Friday night's window opened at 22:30 BST.
    expect(rows(screenTimetable({ entries: [night] }, TZ, at('2026-07-11T03:00:00Z'), 0.5))).toEqual([
      ['2026-07-10T21:30:00.000Z', '2026-07-11T05:30:00.000Z', false],
    ])
  })

  it('leaves out a window that ends at or before from', () => {
    // Friday night's window ends at 05:30 UTC on Saturday exactly.
    expect(screenTimetable({ entries: [night] }, TZ, at('2026-07-11T05:30:00Z'), 0.5)).toEqual([])
    const justBefore = screenTimetable({ entries: [night] }, TZ, at('2026-07-11T05:29:59.999Z'), 0.5)
    expect(rows(justBefore)).toEqual([['2026-07-10T21:30:00.000Z', '2026-07-11T05:30:00.000Z', false]])
  })

  it('leaves out a window that starts at or after from plus days', () => {
    // From Thursday 9 July 21:30 UTC for a day: Thursday night opens at from, Friday night at the end.
    expect(rows(screenTimetable({ entries: [night] }, TZ, at('2026-07-09T21:30:00Z'), 1))).toEqual([
      ['2026-07-09T21:30:00.000Z', '2026-07-10T05:30:00.000Z', false],
    ])
    expect(rows(screenTimetable({ entries: [night] }, TZ, at('2026-07-09T21:30:00Z'), 1.0001)).length).toBe(2)
  })

  it('joins touching windows with the same wake flag', () => {
    // Every night 22:30 to 06:30, plus Saturday 06:30 to 07:30: Friday night runs on to 07:30 BST.
    const schedule: ScheduleShape = { entries: [night, off('06:30', '07:30', ['sat'])] }
    expect(rows(screenTimetable(schedule, TZ, at('2026-07-10T12:00:00Z'), 2))).toEqual([
      ['2026-07-10T21:30:00.000Z', '2026-07-11T06:30:00.000Z', false],
      ['2026-07-11T21:30:00.000Z', '2026-07-12T05:30:00.000Z', false],
    ])
  })

  it('joins an explicit false with a missing flag', () => {
    const schedule: ScheduleShape = { entries: [off('22:30', '06:30', ALL, false), off('06:30', '07:30', ['sat'])] }
    expect(screenTimetable(schedule, TZ, at('2026-07-10T12:00:00Z'), 1)).toHaveLength(1)
  })

  it('does not join touching windows with different wake flags', () => {
    const schedule: ScheduleShape = { entries: [night, off('06:30', '07:30', ['sat'], true)] }
    expect(rows(screenTimetable(schedule, TZ, at('2026-07-10T12:00:00Z'), 2))).toEqual([
      ['2026-07-10T21:30:00.000Z', '2026-07-11T05:30:00.000Z', false],
      ['2026-07-11T05:30:00.000Z', '2026-07-11T06:30:00.000Z', true],
      ['2026-07-11T21:30:00.000Z', '2026-07-12T05:30:00.000Z', false],
    ])
  })

  it('does not join windows with a gap between them', () => {
    const schedule: ScheduleShape = { entries: [night, off('06:31', '07:30', ['sat'])] }
    expect(screenTimetable(schedule, TZ, at('2026-07-10T12:00:00Z'), 1)).toHaveLength(2)
  })

  it('sorts the windows whatever order the entries are in, and joins overlaps into the longest end', () => {
    const schedule: ScheduleShape = { entries: [off('13:00', '14:00', ['sat']), off('08:00', '12:00', ['sat']), off('10:00', '11:00', ['sat'])] }
    expect(rows(screenTimetable(schedule, 'UTC', at('2026-07-11T00:00:00Z'), 1))).toEqual([
      ['2026-07-11T08:00:00.000Z', '2026-07-11T12:00:00.000Z', false],
      ['2026-07-11T13:00:00.000Z', '2026-07-11T14:00:00.000Z', false],
    ])
  })

  it('gives the spring-forward night its real 7 hours', () => {
    // Saturday 28 March 22:30 GMT to Sunday 29 March 06:30 BST (05:30 UTC).
    expect(rows(screenTimetable({ entries: [night] }, TZ, at('2026-03-28T12:00:00Z'), 1))).toEqual([
      ['2026-03-28T22:30:00.000Z', '2026-03-29T05:30:00.000Z', false],
    ])
  })

  it('gives the fall-back night its real 9 hours', () => {
    // Saturday 24 October 22:30 BST (21:30 UTC) to Sunday 25 October 06:30 GMT.
    expect(rows(screenTimetable({ entries: [night] }, TZ, at('2026-10-24T12:00:00Z'), 1))).toEqual([
      ['2026-10-24T21:30:00.000Z', '2026-10-25T06:30:00.000Z', false],
    ])
  })

  it('reads the nights in UTC and in Sydney', () => {
    expect(rows(screenTimetable({ entries: [night] }, 'UTC', at('2026-07-10T12:00:00Z'), 1))).toEqual([
      ['2026-07-10T22:30:00.000Z', '2026-07-11T06:30:00.000Z', false],
    ])
    // Sydney is UTC+10 in July: 22:30 AEST on Friday 10 July is 12:30 UTC.
    expect(rows(screenTimetable({ entries: [night] }, 'Australia/Sydney', at('2026-07-10T12:00:00Z'), 1))).toEqual([
      ['2026-07-10T12:30:00.000Z', '2026-07-10T20:30:00.000Z', false],
    ])
  })
})
