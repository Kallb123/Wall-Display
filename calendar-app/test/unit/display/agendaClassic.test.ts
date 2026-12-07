import { describe, expect, it } from 'vitest'
import { agendaDays } from '../../../app/utils/agenda'
import { agendaCard, agendaCardHeight, agendaClassicMaxRows, agendaDateWeather, agendaDotsIn, agendaGreetingLines, agendaRows, agendaTimeColumn } from '../../../app/utils/agendaClassic'
import type { CalendarEvent } from '../../../shared/types/events'
import type { WeatherSnapshot } from '../../../shared/weather'

// The sums behind the Classic agenda: how many rows fit, the rows of a day, and the card.

const NOW = new Date('2026-10-28T09:41:00Z')
const LONDON = 'Europe/London'

const timed = (start: string, end: string, id: number, people = 0): CalendarEvent => ({
  id, calendar_id: 'family', title: `Event ${id}`, display_title: `Event ${id}`, location: null, start, end, all_day: false, start_date: null, end_date: null,
  people: Array.from({ length: people }, (_, index) => ({ id: `p${index}`, name: 'P', initial: 'P', colour: '#888888' })),
})

const weather: WeatherSnapshot = {
  current: { condition: 'rainy', temperature: 12.4 },
  daily: [
    { date: '2026-10-28', condition: 'rainy', high: 14, low: 8 },
    { date: '2026-10-29', condition: 'partlycloudy', high: 13, low: 7 },
    { date: '2026-10-30', condition: 'sunny', high: 12, low: null },
  ],
  hourly: [],
  temperature_unit: '°C',
  updated_at: NOW.toISOString(),
}

const LANDSCAPE = { width: 2560, height: 1440, orientation: 'landscape' } as const
const PORTRAIT = { width: 1440, height: 2560, orientation: 'portrait' } as const

describe('agendaClassicMaxRows', () => {
  it('holds twelve rows in each list on the landscape stage', () => {
    expect(agendaClassicMaxRows(LANDSCAPE, { card: 242, greeting: 0 })).toEqual([12, 12])
  })

  it('shares the portrait stage 7 to 5 under the clock and the card', () => {
    expect(agendaClassicMaxRows(PORTRAIT, { card: 242, greeting: 0 })).toEqual([10, 7])
  })

  it('has more room with no card, and less with a greeting', () => {
    const [withCard] = agendaClassicMaxRows(PORTRAIT, { card: 242, greeting: 0 })
    const [without] = agendaClassicMaxRows(PORTRAIT, { card: 0, greeting: 0 })
    const [greeted] = agendaClassicMaxRows(PORTRAIT, { card: 242, greeting: 2 })
    expect(without).toBeGreaterThan(withCard)
    expect(greeted).toBeLessThanOrEqual(withCard)
  })

  it('fits the smallest portrait pane, 1300 by 2300, and never gives less than one row', () => {
    expect(agendaClassicMaxRows({ width: 1300, height: 2300, orientation: 'portrait' }, { card: 242, greeting: 0 })).toEqual([9, 6])
    expect(agendaClassicMaxRows({ width: 100, height: 100, orientation: 'portrait' }, { card: 242, greeting: 0 })).toEqual([1, 1])
  })
})

describe('agendaGreetingLines and agendaCardHeight', () => {
  it('counts a greeting\'s lines, none for no greeting', () => {
    expect(agendaGreetingLines(null, 1312)).toBe(0)
    expect(agendaGreetingLines('Happy Halloween!', 1312)).toBe(1)
    expect(agendaGreetingLines('x'.repeat(100), 1312)).toBe(3)
  })

  it('is zero for no card, shorter with no forecast row', () => {
    const card = agendaCard(weather, NOW, LONDON)
    expect(agendaCardHeight(null)).toBe(0)
    expect(agendaCardHeight(card)).toBe(242)
    expect(agendaCardHeight({ ...card!, days: [] })).toBe(180)
  })
})

describe('agendaRows', () => {
  it('puts the marker among today\'s timed events and not in a day with none', () => {
    const [today, tomorrow] = agendaDays([timed('2026-10-28T08:00:00Z', '2026-10-28T09:00:00Z', 1), timed('2026-10-28T12:00:00Z', '2026-10-28T13:00:00Z', 2)], NOW, LONDON)
    expect(agendaRows(today).map(row => row.kind)).toEqual(['timed', 'now', 'timed'])
    expect(agendaRows(tomorrow)).toEqual([])
  })
})

describe('dots and the time column', () => {
  it('sizes the dots to the busiest row, between one and three', () => {
    const rows = (people: number) => agendaRows(agendaDays([timed('2026-10-28T12:00:00Z', '2026-10-28T13:00:00Z', 1, people)], NOW, LONDON)[0])
    expect(agendaDotsIn(rows(0))).toBe(1)
    expect(agendaDotsIn(rows(2))).toBe(2)
    expect(agendaDotsIn(rows(5))).toBe(3)
  })

  it('widens the time column for "Until 10:00"', () => {
    const [, tomorrow] = agendaDays([timed('2026-10-28T22:00:00Z', '2026-10-29T10:00:00Z', 1)], NOW, LONDON)
    expect(agendaTimeColumn(agendaRows(tomorrow))).toBe(250)
    expect(agendaTimeColumn([])).toBe(170)
  })
})

describe('agendaDateWeather', () => {
  it('has the forecast\'s icon and high, nothing for no weather', () => {
    expect(agendaDateWeather(weather, '2026-10-29', NOW, LONDON)).toMatchObject({ high: '13°' })
    expect(agendaDateWeather(null, '2026-10-29', NOW, LONDON)).toBeNull()
  })
})

describe('agendaCard', () => {
  it('has today\'s conditions and the next three days', () => {
    const card = agendaCard(weather, NOW, LONDON)!
    expect(card).toMatchObject({ temperature: '12°', condition: 'Rain', range: 'High 14° · Low 8°' })
    expect(card.days.map(day => [day.short, day.high, day.low])).toEqual([['Thu', '13°', '7°'], ['Fri', '12°', null]])
  })

  it('is null with no weather, and falls back to the forecast once the current conditions are old', () => {
    expect(agendaCard(null, NOW, LONDON)).toBeNull()
    const old = agendaCard(weather, new Date('2026-10-28T13:00:00Z'), LONDON)!
    expect(old.temperature).toBeNull()
    expect(old.condition).toBe('Rain')
  })
})
