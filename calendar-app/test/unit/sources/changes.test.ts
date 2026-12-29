import { describe, expect, it } from 'vitest'
import type { CalendarConfig } from '../../../server/config/schema'
import { calendarChanges } from '../../../server/sources/changes'
import { calendarConfig } from './helpers'

const ics = (id: string, url = `https://example.com/${id}.ics`, pollSeconds = 120) => calendarConfig({ id, source: { type: 'ics', url, poll_seconds: pollSeconds } })
const ha = (id: string, entity = 'calendar.bins') => calendarConfig({ id, source: { type: 'homeassistant', entity_id: entity, poll_seconds: 300 } })

describe('calendarChanges', () => {
  it('names the calendars added, removed, and whose source changed', () => {
    const before: CalendarConfig[] = [ics('a'), ics('b'), ics('c'), ha('d')]
    const after: CalendarConfig[] = [ics('a'), ics('b', 'https://example.com/moved.ics'), ics('e'), ha('d', 'calendar.other')]

    expect(calendarChanges(before, after)).toEqual({ added: ['e'], removed: ['c'], sourceChanged: ['b', 'd'], lookChanged: [] })
  })

  it('does not count a new rule, name, person or poll interval as a new source', () => {
    const before = [ics('a')]
    const after = [{ ...ics('a', undefined, 600), name: 'Renamed', person: 'dad', rules: [{ match: 'x', people: ['mum'] }] } as CalendarConfig]

    expect(calendarChanges(before, after)).toEqual({ added: [], removed: [], sourceChanged: [], lookChanged: ['a'] })
  })

  it('names the calendars whose events look different', () => {
    const before = [ics('a'), ics('b'), ics('c'), ics('d')]
    const after = [{ ...ics('a'), colour: 'transparent' }, { ...ics('b'), icon: '🏅' }, { ...ics('c'), name: 'Renamed' }, { ...ics('d'), casing: 'title' as const }]

    expect(calendarChanges(before, after)).toEqual({ added: [], removed: [], sourceChanged: [], lookChanged: ['a', 'b', 'd'] })
  })

  it('counts a change of type as a change of source', () => {
    expect(calendarChanges([ics('a')], [ha('a')]).sourceChanged).toEqual(['a'])
  })
})
