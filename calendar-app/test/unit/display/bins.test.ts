import { describe, expect, it } from 'vitest'
import { binLook, binReminder, binsByDate, layoutShowsReminder, reminderPill, withoutBins } from '../../../app/utils/bins'
import { BIN_PALETTE } from '../../../app/utils/binEditor'
import { LARGE_TEXT_CONTRAST, contrastRatio } from '../../../app/utils/contrast'
import type { Rgb } from '../../../app/utils/contrast'
import { hexToRgb } from '../../../app/utils/personColour'
import { premadeLayoutFor } from '../../../shared/premade-layouts'
import { ALL_SOFT } from '../../../shared/styles'
import type { CalendarEvent, EventBin } from '../../../shared/types/events'

// Bin days: which date a bin goes on, and when the wall says it goes out.

const LONDON = 'Europe/London'
const BLUE = { name: 'Recycling', colour: '#2F6FBF' }
const BLACK = { name: 'General waste', colour: '#3B3B3B' }

let id = 0
function event(date: string, types: EventBin[] | null, changes: Partial<CalendarEvent> = {}, remindFrom: string | null = '18:00'): CalendarEvent {
  const next = new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString()
  return {
    id: ++id, calendar_id: 'bins', title: 'Bin', display_title: 'Bin', icon: null, location: null,
    start: `${date}T00:00:00.000Z`, end: next, all_day: true, start_date: date, end_date: next.slice(0, 10), people: [],
    ...(types && { bins: { types, remind_from: remindFrom } }),
    ...changes,
  }
}

describe('binsByDate', () => {
  it('puts the bins of a day together, each once, and leaves other events alone', () => {
    const events = [event('2026-10-29', [BLUE]), event('2026-10-29', [BLACK, BLUE]), event('2026-10-29', null), event('2026-11-05', [BLACK])]
    expect([...binsByDate(events, LONDON)]).toEqual([['2026-10-29', [BLUE, BLACK]], ['2026-11-05', [BLACK]]])
    expect(withoutBins(events)).toEqual([events[2]])
  })

  it('puts a timed collection on its day in the wall\'s time zone', () => {
    // 23:30Z on the 1st of July is half past midnight on the 2nd in London.
    const timed = event('2026-07-01', [BLUE], { all_day: false, start_date: null, end_date: null, start: '2026-07-01T23:30:00.000Z', end: '2026-07-02T06:00:00.000Z' })
    expect([...binsByDate([timed], LONDON).keys()]).toEqual(['2026-07-02'])
  })
})

describe('binReminder', () => {
  const tomorrow = [event('2026-10-29', [BLUE])]

  it('is there from its time until midnight, the evening before', () => {
    expect(binReminder(tomorrow, new Date('2026-10-28T17:59:00Z'), LONDON)).toBeNull()
    expect(binReminder(tomorrow, new Date('2026-10-28T18:00:00Z'), LONDON)).toEqual({ bins: [BLUE], text: 'Recycling out tonight' })
    expect(binReminder(tomorrow, new Date('2026-10-28T23:59:00Z'), LONDON)).not.toBeNull()
    expect(binReminder(tomorrow, new Date('2026-10-29T00:00:00Z'), LONDON)).toBeNull()
  })

  it('goes by the wall\'s clock, in summer too', () => {
    const summer = [event('2026-07-02', [BLUE])]
    expect(binReminder(summer, new Date('2026-07-01T16:59:00Z'), LONDON)).toBeNull()
    expect(binReminder(summer, new Date('2026-07-01T17:00:00Z'), LONDON)).not.toBeNull()
  })

  it('names two bins, and counts more', () => {
    expect(binReminder([...tomorrow, event('2026-10-29', [BLACK])], new Date('2026-10-28T20:00:00Z'), LONDON)?.text).toBe('Recycling and General waste out tonight')
    expect(binReminder([event('2026-10-29', [BLUE, BLACK, { name: 'Garden', colour: '#7A4E2D' }])], new Date('2026-10-28T20:00:00Z'), LONDON)?.text).toBe('3 bins out tonight')
  })

  it('is never there when it is turned off', () => {
    expect(binReminder([event('2026-10-29', [BLUE], {}, null)], new Date('2026-10-28T20:00:00Z'), LONDON)).toBeNull()
  })
})

describe('binLook', () => {
  it.each(BIN_PALETTE)('has a letter that reads on $label', ({ colour }) => {
    const { face, letter } = binLook(colour)
    expect(contrastRatio(hexToRgb(letter), face.match(/\d+/g)!.map(Number) as unknown as Rgb)).toBeGreaterThanOrEqual(LARGE_TEXT_CONTRAST)
  })
})

describe('where the reminder goes', () => {
  const stage = { width: 2560, height: 1440, orientation: 'landscape' } as const
  const layout = (view: Parameters<typeof premadeLayoutFor>[0]) => premadeLayoutFor(view, { styles: ALL_SOFT })!

  it('is beside today\'s date where the layout has it', () => {
    expect(layoutShowsReminder(layout('month'), stage, true)).toBe(true)
    expect(layoutShowsReminder(layout('agenda'), stage, true)).toBe(true)
    expect(layoutShowsReminder(layout('agenda'), stage, false)).toBe(false)
    expect(reminderPill(layout('month'), stage, true)).toBeNull()
  })

  it('is a pill elsewhere, larger over photos, and never on the night clock', () => {
    expect(reminderPill(layout('week'), stage, true)).toBe('small')
    expect(reminderPill(layout('photo'), stage, true)).toBe('large')
    expect(reminderPill(layout('night'), stage, true)).toBeNull()
    expect(reminderPill(null, stage, true)).toBeNull()
  })
})
