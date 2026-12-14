import { describe, expect, it } from 'vitest'
import { parseScheduleBody } from '../../../server/schedules/body'

const entry = { days: ['fri', 'mon'], from: '07:00', to: '09:00', action: { type: 'playlist', steps: [{ view: 'week', seconds: 60 }] } }
const body = { name: ' Weekdays ', entries: [entry] }

describe('parseScheduleBody', () => {
  it('returns the schedule, trimmed and with days in week order', () => {
    expect(parseScheduleBody(body)).toEqual({ name: 'Weekdays', entries: [{ ...entry, days: ['mon', 'fri'] }] })
  })

  it('names the field first', () => {
    expect(() => parseScheduleBody({ ...body, name: '' })).toThrow('name must not be empty')
    expect(() => parseScheduleBody({ ...body, entries: [{ ...entry, from: '7am' }] })).toThrow('entries.0.from must be a 24-hour time')
    expect(() => parseScheduleBody({ ...body, entries: [{ ...entry, action: { type: 'playlist', steps: [{ view: 'week', seconds: 5 }] } }] })).toThrow('entries.0.action.steps.0.seconds must be at least 30 seconds')
  })

  it('names an overlap', () => {
    expect(() => parseScheduleBody({ ...body, entries: [entry, { ...entry, from: '08:00', to: '10:00' }] })).toThrow(/^entries\.1/)
  })

  it('names a key that is not a field of a schedule', () => {
    expect(() => parseScheduleBody({ ...body, id: 'other' })).toThrow('id is not a field of a schedule')
  })

  it('refuses something that is not an object', () => {
    expect(() => parseScheduleBody(null)).toThrow('schedule')
  })
})
