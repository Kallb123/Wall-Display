import { describe, expect, it } from 'vitest'
import {
  CLASSIC_SIDE, classicCardHeight, classicCellBackground, classicDayDate, classicDayHeight, classicGreetingHeight, classicListHeight,
  classicTileWidthOn, classicTimedStyle, classicWeatherCard, fitClassicDays,
} from '../../../app/utils/monthClassic'
import type { WeatherSnapshot } from '../../../shared/weather'

const NOW = new Date('2026-10-28T09:41:00Z')

const weather: WeatherSnapshot = {
  current: { condition: 'rainy', temperature: 12.4 },
  daily: [
    { date: '2026-10-28', condition: 'rainy', high: 14, low: 8 },
    { date: '2026-10-29', condition: 'sunny', high: 13, low: 7 },
    { date: '2026-10-30', condition: null, high: null, low: null },
    { date: '2026-10-31', condition: 'cloudy', high: 11, low: null },
  ],
  hourly: [],
  temperature_unit: '°C',
  updated_at: NOW.toISOString(),
}

const NEXT = ['2026-10-29', '2026-10-30', '2026-10-31']

describe('classicTileWidthOn', () => {
  it('takes the side column and the gap off the landscape grid only with the sidebar', () => {
    expect(classicTileWidthOn(2560, false, true)).toBeCloseTo((2560 - 128 - 680 - 64) / 7)
    expect(classicTileWidthOn(2560, false, false)).toBeCloseTo((2560 - 128) / 7)
    expect(classicTileWidthOn(1440, true, true)).toBe(classicTileWidthOn(1440, true, false))
  })
})

describe('classicCellBackground', () => {
  const decorated = new Map([['2026-10-31', { id: 'halloween', accent: 'orange', art: [] }]])

  it('is today\'s tint, which wins over a special day', () => {
    expect(classicCellBackground({ today: true, date: '2026-10-31' }, decorated)).toBe('var(--today-cell)')
  })

  it('mixes a special day\'s accent into the page, and is clear otherwise', () => {
    expect(classicCellBackground({ today: false, date: '2026-10-31' }, decorated)).toBe('color-mix(in oklch, orange var(--classic-tint), var(--bg))')
    expect(classicCellBackground({ today: false, date: '2026-10-30' }, decorated)).toBe('transparent')
  })

  it('mixes a linked person\'s colour in OKLab, so a blue doesn\'t turn green on the way to the page', () => {
    const linked = new Map([['2026-10-30', { id: 'theo-birthday', accent: '#5F94C4', linked: true, art: [], people: [] }]])
    expect(classicCellBackground({ today: false, date: '2026-10-30' }, linked)).toBe('color-mix(in oklab, #5F94C4 var(--classic-tint), var(--bg))')
  })
})

describe('classicTimedStyle', () => {
  const row = { people: [{ colour: '#ff0000' }], column: 2, lane: 1 }

  it('is bare, ringed in the ground, without the fill', () => {
    expect(classicTimedStyle(row, 'var(--bg)', false)).toEqual({ gridColumn: 3, gridRow: 3, '--ring': 'var(--bg)' })
  })

  it('is a fill with the fill on, in the lane it had, and its wrapped lanes', () => {
    const style = classicTimedStyle(row, 'var(--bg)', true, 2)
    expect(style).toMatchObject({ gridColumn: 3, gridRow: '3 / span 2', '--lines': 2 })
    expect(style.background).toContain('#ff0000')
  })
})

describe('classicDayDate', () => {
  it('writes the weekday, the day and the month', () => {
    expect(classicDayDate('2026-10-28')).toBe('Wed 28 Oct')
  })
})

describe('classicWeatherCard', () => {
  it('has the conditions now, today\'s range and the days that have a forecast', () => {
    const card = classicWeatherCard(weather, NOW, '2026-10-28', NEXT)!

    expect(card).toMatchObject({ temperature: '12°', condition: 'Rain', highLow: 'High 14° · Low 8°' })
    expect(card.forecast.map(day => [day.weekday, day.high, day.low])).toEqual([['Thu', '13°', '7°'], ['Sat', '11°', null]])
  })

  it('is null with no weather, and with none that is known', () => {
    expect(classicWeatherCard(null, NOW, '2026-10-28', NEXT)).toBeNull()
    expect(classicWeatherCard({ ...weather, current: { condition: null, temperature: null }, daily: [] }, NOW, '2026-10-28', NEXT)).toBeNull()
  })

  it('falls back to today\'s forecast when the current conditions are too old', () => {
    const card = classicWeatherCard(weather, new Date('2026-10-28T20:00:00Z'), '2026-10-28', NEXT)!

    expect(card.temperature).toBeNull()
    expect(card.condition).toBe('Rain')
  })
})

describe('classicCardHeight', () => {
  it('is zero for no card, and counts the rows it has', () => {
    const full = classicWeatherCard(weather, NOW, '2026-10-28', NEXT)!
    expect(classicCardHeight(null)).toBe(0)
    expect(classicCardHeight(full)).toBe(72 + 108 + 28 + 34)
    expect(classicCardHeight({ ...full, forecast: [] })).toBe(72 + 108)
    expect(classicCardHeight({ forecast: full.forecast })).toBe(72 + 34)
  })
})

describe('the side list fit', () => {
  const four = [4, 3, 3, 4]

  it('sizes a day from its name and rows, and a day with nothing as one row', () => {
    expect(classicDayHeight(3)).toBeCloseTo(46.2 + 3 * 48.4)
    expect(classicDayHeight(0)).toBe(classicDayHeight(1))
  })

  it('has room for the mock\'s four days at 2560 by 1440', () => {
    const available = classicListHeight({ stageHeight: 1440, showTitle: true, greeting: null, card: { forecast: [{} as never], icon: null, temperature: '12°', condition: null, highLow: null } })

    expect(available).toBeGreaterThan(930)
    expect(fitClassicDays(four, available)).toBe(4)
  })

  it('drops the days at the end that do not fit, whole, at 2200 by 1300', () => {
    const available = classicListHeight({ stageHeight: 1300, showTitle: true, greeting: null, card: { forecast: [{} as never], icon: null, temperature: '12°', condition: null, highLow: null } })

    expect(fitClassicDays(four, available)).toBe(3)
  })

  it('never shows fewer than today, and never more days than it was given', () => {
    expect(fitClassicDays([4, 4], 10)).toBe(1)
    expect(fitClassicDays([1, 1], 5000)).toBe(2)
    expect(fitClassicDays([], 5000)).toBe(0)
  })

  it('counts the gap between days', () => {
    const two = classicDayHeight(2) * 2 + CLASSIC_SIDE.list.dayGap
    expect(fitClassicDays([2, 2], two)).toBe(2)
    expect(fitClassicDays([2, 2], two - 2)).toBe(1)
  })

  it('has less room under a greeting, a card or a title', () => {
    const card = { forecast: [], icon: null, temperature: '12°', condition: null, highLow: null }
    const bare = classicListHeight({ stageHeight: 1440, showTitle: false, greeting: null, card: null })
    expect(classicListHeight({ stageHeight: 1440, showTitle: true, greeting: null, card: null })).toBeLessThan(bare)
    expect(classicListHeight({ stageHeight: 1440, showTitle: false, greeting: 'Happy Halloween!', card: null })).toBeLessThan(bare)
    expect(classicListHeight({ stageHeight: 1440, showTitle: false, greeting: null, card })).toBeLessThan(bare)
  })

  it('counts more lines for a long greeting', () => {
    expect(classicGreetingHeight('Happy Halloween!')).toBeCloseTo(56 * 1.05)
    expect(classicGreetingHeight('x'.repeat(80))).toBeGreaterThan(2 * 38)
  })
})
