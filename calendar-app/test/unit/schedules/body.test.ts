import { describe, expect, it } from 'vitest'
import { parseScheduleBody } from '../../../server/schedules/body'

const entry = { days: ['fri', 'mon'], from: '07:00', to: '09:00', action: { type: 'playlist', steps: [{ view: 'week', seconds: 60 }] } }
const body = { name: ' Weekdays ', entries: [entry] }

describe('parseScheduleBody', () => {
  it('returns the schedule, trimmed and with days in week order', () => {
    expect(parseScheduleBody(body)).toEqual({ name: 'Weekdays', entries: [{ ...entry, days: ['mon', 'fri'] }], overrides: [] })
  })

  it('names the field first', () => {
    expect(() => parseScheduleBody({ ...body, name: '' })).toThrow('name must not be empty')
    expect(() => parseScheduleBody({ ...body, entries: [{ ...entry, from: '7am' }] })).toThrow('entries.0.from must be a 24-hour time')
    expect(() => parseScheduleBody({ ...body, entries: [{ ...entry, action: { type: 'playlist', steps: [{ view: 'week', seconds: 5 }] } }] })).toThrow('entries.0.action.steps.0.seconds must be at least 30 seconds')
  })

  it('names an overlap', () => {
    expect(() => parseScheduleBody({ ...body, entries: [entry, { ...entry, from: '08:00', to: '10:00' }] })).toThrow(/^entries\.1/)
  })

  describe('date overrides', () => {
    const christmas = { id: 'christmas', name: ' Christmas Day ', dates: { type: 'yearly', month: 12, day: 25 }, mode: 'replace_day', entries: [{ from: '00:00', to: '00:00', action: { type: 'screen_off' } }] }

    it('reads them, trimming the name and filling in wake_on_presence', () => {
      expect(parseScheduleBody({ ...body, overrides: [christmas] }).overrides).toEqual([{ ...christmas, name: 'Christmas Day', entries: [{ from: '00:00', to: '00:00', action: { type: 'screen_off', wake_on_presence: false } }] }])
    })

    it('names the field of a bad override', () => {
      expect(() => parseScheduleBody({ ...body, overrides: [{ ...christmas, mode: 'swap' }] })).toThrow('overrides.0.mode must be replace_day or on_top')
      expect(() => parseScheduleBody({ ...body, overrides: [{ ...christmas, dates: { type: 'date', date: '2026-02-30' } }] })).toThrow('overrides.0.dates.date is not a real date')
      expect(() => parseScheduleBody({ ...body, overrides: [{ ...christmas, dates: { type: 'range', from: '2026-08-03', to: '2026-07-20' } }] })).toThrow('overrides.0.dates.to must not end before it starts')
      expect(() => parseScheduleBody({ ...body, overrides: [{ ...christmas, dates: { type: 'special_day', special_day: 'a', scene: 'b' } }] })).toThrow('overrides.0.dates must name exactly one of special_day and scene')
      expect(() => parseScheduleBody({ ...body, overrides: [{ ...christmas, entries: [] }] })).toThrow('overrides.0.entries must have at least one entry')
      expect(() => parseScheduleBody({ ...body, overrides: [christmas, { ...christmas, name: 'Again' }] })).toThrow('overrides.1.id repeats the id "christmas"')
    })

    it('names an overlap between an override\'s own entries', () => {
      const entries = [{ from: '07:00', to: '09:00', action: { type: 'screen_off' } }, { from: '08:00', to: '10:00', action: { type: 'screen_off' } }]

      expect(() => parseScheduleBody({ ...body, overrides: [{ ...christmas, entries }] })).toThrow(/^overrides\.0\.entries\.1 overlaps/)
    })
  })

  it('names a key that is not a field of a schedule', () => {
    expect(() => parseScheduleBody({ ...body, id: 'other' })).toThrow('id is not a field of a schedule')
  })

  it('refuses something that is not an object', () => {
    expect(() => parseScheduleBody(null)).toThrow('schedule')
  })
})
