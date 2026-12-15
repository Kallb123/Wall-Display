import { describe, expect, it } from 'vitest'
import type { ScheduleRun } from '../../../shared/display'
import type { Schedule, ScheduleEntry, ScheduleStep } from '../../../shared/schedules'
import type { Weekday } from '../../../shared/schedule-windows'
import { WEEKDAYS } from '../../../shared/schedule-windows'
import { REMOTE_PAUSE_MINUTES, remoteScheduleStatus, scheduleUntilChoices, scheduleUntilLabel, timeLeftLabel } from '../../../app/utils/remoteSchedule'

const London = 'Europe/London'
const WEEKDAYS_ONLY: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri']
const step = (view: ScheduleStep['view'], seconds: number, extra: Partial<ScheduleStep> = {}): ScheduleStep => ({ view, seconds, ...extra })
const playlist = (days: Weekday[], from: string, to: string, ...steps: ScheduleStep[]): ScheduleEntry => ({ days, from, to, action: { type: 'playlist', steps } })
const screenOff = (days: Weekday[], from: string, to: string): ScheduleEntry => ({ days, from, to, action: { type: 'screen_off', wake_on_presence: false } })

// Weekdays: 06:30-08:30 agenda 2 min then month 3 min; 08:30-16:00 agenda 10 min then month 10 min
// (a 20 minute cycle in 7 h 30 min, so the window ends half way through a cycle); 16:00-22:30 the photo
// frame alone. Every night 22:30-06:30 the screen is off. Saturday and Sunday daytime is a gap.
const kitchen: Schedule = {
  id: 'kitchen-week',
  name: 'Kitchen week',
  overrides: [],
  entries: [
    playlist(WEEKDAYS_ONLY, '06:30', '08:30', step('agenda', 120), step('month', 180)),
    playlist(WEEKDAYS_ONLY, '08:30', '16:00', step('agenda', 600), step('month', 600)),
    playlist(WEEKDAYS_ONLY, '16:00', '22:30', step('photo', 300)),
    screenOff([...WEEKDAYS], '22:30', '06:30'),
  ],
}
const LAYOUTS = [{ id: 'kitchen', name: 'Kitchen wall' }]

const run = (changes: Partial<ScheduleRun> = {}): ScheduleRun => ({
  id: 'kitchen-week',
  override: null,
  entry: 0,
  window_start: null,
  entry_ends_at: null,
  kind: 'playlist',
  step: 0,
  photo_feed: null,
  scene: null,
  wake_on_presence: false,
  anchor: null,
  paused_until: null,
  paused_by: null,
  screen_off: false,
  ...changes,
})

const status = (at: string, changes: Partial<ScheduleRun> = {}, schedule: Schedule | null = kitchen) =>
  remoteScheduleStatus(run(changes), schedule, London, new Date(at), LAYOUTS)

// Wednesday 16 December 2026 is in GMT; Wednesday 15 July 2026 is in BST.
const WED_MONTH = '2026-12-16T07:02:00Z' // 32 min into the first entry: month, with 3 min of its 3 min left

describe('timeLeftLabel', () => {
  it('says under a minute below 60 seconds', () => {
    expect(timeLeftLabel(0)).toBe('under a minute left')
    expect(timeLeftLabel(59_000)).toBe('under a minute left')
  })

  it('says 1 min at exactly 60 seconds', () => {
    expect(timeLeftLabel(60_000)).toBe('1 min left')
  })

  it('rounds a part minute up', () => {
    expect(timeLeftLabel(181_000)).toBe('4 min left')
    expect(timeLeftLabel(180_000)).toBe('3 min left')
  })

  it('switches to hours at 60 minutes', () => {
    expect(timeLeftLabel(59 * 60_000 + 1000)).toBe('1 h left')
    expect(timeLeftLabel(60 * 60_000)).toBe('1 h left')
    expect(timeLeftLabel(80 * 60_000)).toBe('1 h 20 min left')
  })
})

describe('remoteScheduleStatus', () => {
  it('is null with no run, for a schedule that is not in the library, and for another schedule\'s id', () => {
    const now = new Date(WED_MONTH)

    expect(remoteScheduleStatus(null, kitchen, London, now, LAYOUTS)).toBeNull()
    expect(remoteScheduleStatus(run(), null, London, now, LAYOUTS)).toBeNull()
    expect(remoteScheduleStatus(run({ id: 'holiday' }), kitchen, London, now, LAYOUTS)).toBeNull()
  })

  it('names the step and the time left in a playlist, with the step after it', () => {
    expect(status(WED_MONTH)).toEqual({ title: 'Month', detail: '3 min left, then Agenda', override: null, paused: null, canNext: true, canPause: true })
  })

  it('counts the minutes down with the clock, not the server\'s message', () => {
    expect(status('2026-12-16T07:03:30Z')!.detail).toBe('2 min left, then Agenda')
    expect(status('2026-12-16T07:04:30Z')!.detail).toBe('under a minute left, then Agenda')
  })

  it('works the same in summer time', () => {
    // 07:02 BST is 06:02 UTC, 32 minutes into the entry that opened at 06:30 BST.
    expect(status('2026-07-15T06:02:00Z')).toEqual({ title: 'Month', detail: '3 min left, then Agenda', override: null, paused: null, canNext: true, canPause: true })
  })

  it('reads against the clock for the last step before the window ends, and names what follows', () => {
    // The 08:30-16:00 entry ends 10 minutes into a cycle, so its last 10 minutes are an agenda step.
    expect(status('2026-12-16T15:55:00Z')).toEqual({ title: 'Agenda', detail: 'until 16:00, then Photo frame', override: null, paused: null, canNext: true, canPause: true })
  })

  it('says the clock time in local time in summer', () => {
    expect(status('2026-07-15T14:55:00Z')!.detail).toBe('until 16:00, then Photo frame')
  })

  it('reads a single-step playlist against the clock, with the screen going off after it', () => {
    expect(status('2026-12-16T18:00:00Z')).toEqual({ title: 'Photo frame', detail: 'until 22:30, then the screen goes off', override: null, paused: null, canNext: false, canPause: true })
  })

  it('says the wall stays as it is when a playlist ends into a gap', () => {
    const gapAfter: Schedule = { ...kitchen, entries: [playlist(WEEKDAYS_ONLY, '06:30', '08:30', step('agenda', 120), step('month', 180))] }
    expect(status('2026-12-16T08:29:00Z', {}, gapAfter)!.detail).toBe('until 08:30, then the wall stays as it is')
  })

  it('moves to the step an anchor from next step gives', () => {
    // Without an anchor 07:02 is a month step; an anchor a minute back puts the cycle one minute in: agenda, 1 min left.
    const anchor = { window_start: '2026-12-16T06:30:00.000Z', at: '2026-12-16T07:01:00.000Z' }

    expect(status(WED_MONTH, { anchor })).toEqual({ title: 'Agenda', detail: '1 min left, then Month', override: null, paused: null, canNext: true, canPause: true })
  })

  it('ignores an anchor from another window', () => {
    const anchor = { window_start: '2026-12-15T06:30:00.000Z', at: '2026-12-16T07:01:00.000Z' }

    expect(status(WED_MONTH, { anchor })!.title).toBe('Month')
  })

  it('names a custom layout step by the layout', () => {
    const custom: Schedule = { ...kitchen, entries: [playlist(WEEKDAYS_ONLY, '06:30', '08:30', step('custom', 300, { layout: 'kitchen' }))] }

    expect(status(WED_MONTH, {}, custom)!.title).toBe('Kitchen wall')
  })

  it('says the screen is off until the entry ends, with the day when that is tomorrow', () => {
    const evening = status('2026-12-16T23:00:00Z')
    expect(evening).toEqual({ title: 'Screen off', detail: 'until Thu 06:30', override: null, paused: null, canNext: false, canPause: true })

    const early = status('2026-12-17T05:00:00Z')
    expect(early).toEqual({ title: 'Screen off', detail: 'until 06:30', override: null, paused: null, canNext: false, canPause: true })
  })

  it('gives the screen-off end in summer time', () => {
    // 23:00 BST on Wednesday, and 05:00 BST on Thursday.
    expect(status('2026-07-15T22:00:00Z')!.detail).toBe('until Thu 06:30')
    expect(status('2026-07-16T04:00:00Z')!.detail).toBe('until 06:30')
  })

  it('says it is between entries in a gap, until the next one starts', () => {
    // Saturday midday: only the night's screen-off entry is left, so the wall is left as it is.
    expect(status('2026-12-19T12:00:00Z')).toEqual({ title: 'Between entries', detail: 'The wall stays as it is until 22:30', override: null, paused: null, canNext: false, canPause: false })
  })

  it('says the wall stays as it is with nothing ahead in a gap', () => {
    const empty: Schedule = { ...kitchen, entries: [] }

    expect(status(WED_MONTH, {}, empty)).toEqual({ title: 'Between entries', detail: 'The wall stays as it is', override: null, paused: null, canNext: false, canPause: false })
  })

  describe('paused', () => {
    it('says until when a manual pause ends, in the zone\'s clock', () => {
      const result = status('2026-12-16T10:00:00Z', { paused_by: 'manual', paused_until: '2026-12-16T10:12:00.000Z' })

      expect(result).toEqual({ title: 'Paused', detail: 'until 10:12', override: null, paused: 'manual', canNext: true, canPause: false })
    })

    it('says until the next entry when the pause has no time, or its time has gone', () => {
      expect(status('2026-12-16T10:00:00Z', { paused_by: 'manual', paused_until: null })!.detail).toBe('until the next entry')
      expect(status('2026-12-16T10:00:00Z', { paused_by: 'manual', paused_until: '2026-12-16T09:59:00.000Z' })!.detail).toBe('until the next entry')
    })

    it('names a pause that ends tomorrow with its day', () => {
      expect(status('2026-12-16T10:00:00Z', { paused_by: 'manual', paused_until: '2026-12-17T07:00:00.000Z' })!.detail).toBe('until Thu 07:00')
    })

    it('has no Next step in a pause over screen off or a gap', () => {
      expect(status('2026-12-16T23:00:00Z', { paused_by: 'manual' })).toMatchObject({ paused: 'manual', canNext: false, canPause: false })
      expect(status('2026-12-19T12:00:00Z', { paused_by: 'manual' })).toMatchObject({ paused: 'manual', canNext: false, canPause: false })
    })

    it('says a night pause waits for the room to be light, and still lets Next step work', () => {
      expect(status('2026-12-16T10:00:00Z', { paused_by: 'night' })).toEqual({
        title: 'Paused for the night',
        detail: 'It picks up again when the room is light',
        override: null,
        paused: 'night',
        canNext: true,
        canPause: false,
      })
    })
  })

  describe('a date override in charge', () => {
    const christmas: Schedule = {
      ...kitchen,
      overrides: [{
        id: 'christmas',
        name: 'Christmas Day',
        dates: { type: 'yearly', month: 12, day: 25 },
        mode: 'replace_day',
        entries: [{ from: '00:00', to: '00:00', action: { type: 'playlist', steps: [step('photo', 600), step('month', 300)] } }],
      }],
    }
    const onChristmas = (at: string, changes: Partial<ScheduleRun> = {}) => remoteScheduleStatus(run(changes), christmas, London, new Date(at), LAYOUTS)

    it('names the override and reads the override\'s entry, not the week\'s entry with the same index', () => {
      expect(onChristmas('2026-12-25T10:02:00Z')).toEqual({ title: 'Photo frame', detail: '8 min left, then Month', override: 'Christmas Day', paused: null, canNext: true, canPause: true })
    })

    it('names no override on another day', () => {
      expect(onChristmas('2026-12-24T07:02:00Z')?.override).toBeNull()
    })

    it('uses the override days the server resolved for a special-day override', () => {
      const birthdays: Schedule = { ...christmas, overrides: [{ ...christmas.overrides[0]!, id: 'birthdays', name: 'Birthdays', dates: { type: 'special_day', scene: 'birthday' } }] }
      const at = new Date('2026-12-16T10:02:00Z')
      expect(remoteScheduleStatus(run(), birthdays, London, at, LAYOUTS)?.override).toBeNull()
      expect(remoteScheduleStatus(run(), birthdays, London, at, LAYOUTS, { birthdays: ['2026-12-16'] })).toMatchObject({ title: 'Photo frame', override: 'Birthdays' })
    })

    it('says the screen is off for an override\'s screen-off entry', () => {
      const dark: Schedule = { ...christmas, overrides: [{ ...christmas.overrides[0]!, entries: [{ from: '23:00', to: '07:30', action: { type: 'screen_off', wake_on_presence: false } }] }] }
      expect(remoteScheduleStatus(run(), dark, London, new Date('2026-12-25T23:30:00Z'), LAYOUTS)).toMatchObject({ title: 'Screen off', detail: 'until Sat 07:30', override: 'Christmas Day' })
    })
  })

  it('pauses the remote for 30 minutes', () => {
    expect(REMOTE_PAUSE_MINUTES).toBe(30)
  })
})

describe('scheduleUntilChoices', () => {
  it('lists the ends of the days as local midnights', () => {
    // Wednesday 16 December 2026, 10:00 in London (GMT).
    const choices = scheduleUntilChoices(new Date('2026-12-16T10:00:00Z'), London)
    expect(choices).toEqual([
      { value: '2026-12-17T00:00:00.000Z', label: 'Rest of today' },
      { value: '2026-12-18T00:00:00.000Z', label: 'Until end of tomorrow' },
      { value: '2026-12-19T00:00:00.000Z', label: 'Until end of Friday' },
      { value: '2026-12-20T00:00:00.000Z', label: 'Until end of Saturday' },
      { value: '2026-12-21T00:00:00.000Z', label: 'Until end of Sunday' },
      { value: '2026-12-22T00:00:00.000Z', label: 'Until end of Monday' },
      { value: '2026-12-23T00:00:00.000Z', label: 'Until end of Tuesday' },
      { value: '2026-12-30T00:00:00.000Z', label: 'For 2 weeks' },
      { value: '2027-01-13T00:00:00.000Z', label: 'For 4 weeks' },
    ])
  })

  it('stays within 30 days', () => {
    const now = new Date('2026-12-16T23:59:00Z')
    const last = scheduleUntilChoices(now, London).at(-1)!
    expect(new Date(last.value).getTime()).toBeLessThanOrEqual(now.getTime() + 30 * 24 * 3600 * 1000)
  })

  it('follows the clocks through the spring change', () => {
    // Sunday 28 March 2027: London goes to BST at 01:00. Saturday 27th, 12:00 GMT.
    const choices = scheduleUntilChoices(new Date('2027-03-27T12:00:00Z'), London)
    expect(choices[0]!.value).toBe('2027-03-28T00:00:00.000Z')
    expect(choices[1]).toEqual({ value: '2027-03-28T23:00:00.000Z', label: 'Until end of tomorrow' })
    expect(choices[2]!.value).toBe('2027-03-29T23:00:00.000Z')
  })

  it('follows the clocks through the autumn change', () => {
    // Sunday 31 October 2027: London goes back to GMT at 02:00. Saturday 30th, 12:00 BST.
    const choices = scheduleUntilChoices(new Date('2027-10-30T11:00:00Z'), London)
    expect(choices[0]!.value).toBe('2027-10-30T23:00:00.000Z')
    expect(choices[1]!.value).toBe('2027-11-01T00:00:00.000Z')
    expect(choices[2]!.value).toBe('2027-11-02T00:00:00.000Z')
  })

  it('uses the zone\'s date, not UTC\'s', () => {
    // 23:30 on the 16th in New York is already the 17th in UTC.
    const choices = scheduleUntilChoices(new Date('2026-12-17T04:30:00Z'), 'America/New_York')
    expect(choices[0]!.value).toBe('2026-12-17T05:00:00.000Z')
  })
})

describe('scheduleUntilLabel', () => {
  const now = new Date('2026-12-16T10:00:00Z')

  it('names the end of a day', () => {
    expect(scheduleUntilLabel(new Date('2026-12-17T00:00:00Z'), London, now)).toBe('until midnight')
    expect(scheduleUntilLabel(new Date('2026-12-18T00:00:00Z'), London, now)).toBe('until the end of tomorrow')
    expect(scheduleUntilLabel(new Date('2026-12-22T00:00:00Z'), London, now)).toBe('until the end of Mon 21 Dec')
  })

  it('names an instant that is not a midnight', () => {
    expect(scheduleUntilLabel(new Date('2026-12-16T14:30:00Z'), London, now)).toBe('until 14:30')
    expect(scheduleUntilLabel(new Date('2026-12-20T14:30:00Z'), London, now)).toBe('until Sun 20 Dec 14:30')
  })

  it('reads summer midnights in the zone', () => {
    const summer = new Date('2027-10-30T11:00:00Z')
    expect(scheduleUntilLabel(new Date('2027-10-30T23:00:00Z'), London, summer)).toBe('until midnight')
    expect(scheduleUntilLabel(new Date('2027-11-01T00:00:00Z'), London, summer)).toBe('until the end of tomorrow')
  })
})

describe('a scene step (PR P.10)', () => {
  const christmas: Schedule = { id: 'christmas-week', name: 'Christmas week', overrides: [], entries: [playlist([...WEEKDAYS], '08:00', '20:00', step('scene', 600, { scene: 'christmas' }), step('photo', 1200))] }

  it('names the scene from the looks the socket sent, or just Scene', () => {
    const at = new Date('2026-12-16T08:02:00Z')
    const named = remoteScheduleStatus(run({ id: 'christmas-week', scene: 'christmas' }), christmas, London, at, LAYOUTS, {}, [{ id: 'christmas', name: 'Christmas' }])!
    expect(named.title).toBe('Christmas scene')
    expect(named.detail).toBe('8 min left, then Photo frame')
    expect(remoteScheduleStatus(run({ id: 'christmas-week' }), christmas, London, at, LAYOUTS)!.title).toBe('Scene')
  })
})
