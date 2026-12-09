import { describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import MonthClassicView from '~/components/views/MonthClassicView.vue'
import { fixtureEvents } from '../helpers/fixtureEvents'
import { eventFill } from '~/utils/eventFill'
import { NO_SPECIAL_DAYS } from '~/utils/views'
import { DEFAULT_PANE_OPTIONS } from '../../shared/layouts'
import type { ResolvedPaneOptions } from '../../shared/layouts'
import type { ViewProps } from '~/utils/views'
import type { Takeover } from '../../shared/special-days'
import type { WeatherSnapshot } from '../../shared/weather'

// The Classic month view on the fixture family and the day the mocks are set on,
// Wed 28 Oct 2026. The layout is tested in test/unit/shared and the sums in
// test/unit/display/monthClassic.test.ts; this is that it is drawn.

const NOW = new Date('2026-10-28T09:41:00Z')
const events = fixtureEvents()

const weather: WeatherSnapshot = {
  current: { condition: 'rainy', temperature: 12.4 },
  daily: [
    { date: '2026-10-28', condition: 'rainy', high: 14, low: 8 },
    { date: '2026-10-29', condition: 'sunny', high: 13, low: 7 },
    { date: '2026-10-30', condition: 'cloudy', high: 12, low: 6 },
    { date: '2026-10-31', condition: 'rainy', high: 11, low: 5 },
  ],
  hourly: [],
  temperature_unit: '°C',
  updated_at: NOW.toISOString(),
}

const landscape = { width: 2560, height: 1440, orientation: 'landscape' } as const
const portraitStage = { width: 1440, height: 2560, orientation: 'portrait' } as const

const props = (overrides: Partial<ViewProps> = {}): ViewProps => ({
  view: 'month', stage: landscape, events, now: NOW, timezone: 'Europe/London', month: '2026-10', weekStart: 'monday', weekOf: '2026-10-28', weekHours: { from: 7, to: 21 }, dayParts: { afternoon: 12, evening: 17 }, weather, specialDays: NO_SPECIAL_DAYS, ...overrides,
})
const options = (overrides: Partial<ResolvedPaneOptions>): ResolvedPaneOptions => ({ ...DEFAULT_PANE_OPTIONS, ...overrides })
const takeover: Takeover = { palette: 'night', greeting: 'Happy Halloween!' } as Takeover

vi.mock('~/utils/eventFill', { spy: true })

describe('MonthClassicView landscape', () => {
  it('is marked Classic and draws five ruled weeks with today flagged once', async () => {
    const wrapper = await mountSuspended(MonthClassicView, { props: props() })

    expect(wrapper.find('[data-testid="month-view"]').attributes('data-style')).toBe('classic')
    const tiles = wrapper.findAll('[data-testid="day-tile"]')
    expect(tiles).toHaveLength(35)
    expect(tiles.filter(tile => tile.attributes('data-today') === 'true').map(tile => tile.attributes('data-date'))).toEqual(['2026-10-28'])
    expect(wrapper.find('[data-testid="month-title"]').text()).toBe('October 2026')
  })

  it('has the card then the lists in the column, with the fixture\'s forecast', async () => {
    const wrapper = await mountSuspended(MonthClassicView, { props: props() })

    expect(wrapper.find('[data-testid="weather-now"]').text()).toContain('12°')
    expect(wrapper.findAll('[data-testid="card-forecast"]').map(day => day.attributes('data-date'))).toEqual(['2026-10-29', '2026-10-30', '2026-10-31'])
    const days = wrapper.findAll('[data-testid="panel-day"]')
    expect(days[0]!.find('h2').text()).toBe('Today')
    expect(days[0]!.text()).toContain('Wed 28 Oct')
    expect(days[0]!.text()).toContain('All day')
    expect(days.map(day => day.attributes('data-date')).slice(0, 2)).toEqual(['2026-10-28', '2026-10-29'])
  })

  it('draws a dot for each person on bars and rows, and no badges', async () => {
    const wrapper = await mountSuspended(MonthClassicView, { props: props() })

    const bar = wrapper.findAll('[data-kind="bar"]').find(candidate => candidate.text().includes('Half term'))!
    expect(bar.find('.dot').exists()).toBe(true)
    expect(wrapper.find('.badge').exists()).toBe(false)
    expect(wrapper.find('[data-kind="timed"] .time').exists()).toBe(true)
  })

  it('shows the same "+N more" as the layout and veils the past', async () => {
    const wrapper = await mountSuspended(MonthClassicView, { props: props() })

    expect(wrapper.findAll('[data-testid="more"]').map(label => label.text())).toContain('+2 more')
    expect(wrapper.findAll('[data-testid="veil"]').length).toBeGreaterThan(0)
  })

  it('leaves the fourth day out when the pane\'s height cannot hold it, and never shows a part of a day', async () => {
    const full = await mountSuspended(MonthClassicView, { props: props() })
    const small = await mountSuspended(MonthClassicView, { props: props({ stage: { width: 2200, height: 1300, orientation: 'landscape' } }) })

    const count = (wrapper: typeof full) => wrapper.findAll('[data-testid="panel-day"]').length
    expect(count(small)).toBeLessThan(count(full) + 1)
    expect(count(small)).toBeGreaterThanOrEqual(2)
    expect(small.findAll('[data-testid="panel-day"]').map(day => day.attributes('data-date'))[0]).toBe('2026-10-28')
  })

  it('has no card with no weather, and no forecast in the cells', async () => {
    const wrapper = await mountSuspended(MonthClassicView, { props: props({ weather: null }) })

    expect(wrapper.find('[data-testid="weather-card"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="cell-weather"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-testid="panel-day"]').length).toBeGreaterThan(0)
  })

  it('shows the forecast beside dates from today on, and not when the option is off', async () => {
    const on = await mountSuspended(MonthClassicView, { props: props() })
    const off = await mountSuspended(MonthClassicView, { props: props({ paneOptions: options({ weather_on_dates: false }) }) })

    expect(on.findAll('[data-testid="cell-weather"]').map(cell => cell.attributes('data-date'))).toEqual(['2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31'])
    expect(off.find('[data-testid="cell-weather"]').exists()).toBe(false)
    expect(off.find('[data-testid="weather-card"]').exists()).toBe(true)
  })

  it('puts the takeover\'s greeting before the card in the column', async () => {
    const wrapper = await mountSuspended(MonthClassicView, { props: props({ specialDays: { tiles: [], takeover } }) })

    const side = wrapper.find('.side')
    expect(side.find('[data-testid="greeting"]').text()).toBe('Happy Halloween!')
    const order = side.element.innerHTML
    expect(order.indexOf('data-testid="greeting"')).toBeLessThan(order.indexOf('data-testid="weather-card"'))
  })

  it('tints and decorates a special day\'s cell', async () => {
    const tiles = [{ date: '2026-10-31', days: [{ id: 'halloween', name: 'Halloween', palette: 'night', tile_art: ['pumpkin.svg'] }] }] as unknown as ViewProps['specialDays']['tiles']
    const wrapper = await mountSuspended(MonthClassicView, { props: props({ specialDays: { tiles, takeover: null } }) })

    const tile = wrapper.find('[data-testid="day-tile"][data-special="halloween"]')
    expect(tile.attributes('data-date')).toBe('2026-10-31')
    expect(wrapper.findAll('[data-testid="tile-art"]')).toHaveLength(1)
  })

  it('draws a dot in the person\'s colour in a linked day\'s cell, even with no art', async () => {
    const theo = { id: 'theo', name: 'Theo', initial: 'T', colour: '#4A7FC1' }
    const tiles = [{ date: '2026-10-31', days: [{ id: 'bday', name: 'Birthday', palette: 'warm', tile_art: [], person: theo }] }] as unknown as ViewProps['specialDays']['tiles']
    const wrapper = await mountSuspended(MonthClassicView, { props: props({ specialDays: { tiles, takeover: null } }) })

    const dots = wrapper.findAll('[data-testid="special-person"]')
    expect(dots).toHaveLength(1)
    expect(dots[0]!.attributes('data-variant')).toBe('dot')
    expect(dots[0]!.attributes('data-person')).toBe('theo')
    expect(dots[0]!.attributes('style')).toContain('background: #4A7FC1')
    expect(dots[0]!.text()).toBe('')
  })

  it('draws no dot for an unlinked day', async () => {
    const tiles = [{ date: '2026-10-31', days: [{ id: 'halloween', name: 'Halloween', palette: 'night', tile_art: ['pumpkin.svg'], person: null }] }] as unknown as ViewProps['specialDays']['tiles']
    const wrapper = await mountSuspended(MonthClassicView, { props: props({ specialDays: { tiles, takeover: null } }) })

    expect(wrapper.find('[data-testid="special-person"]').exists()).toBe(false)
  })

  it('carries the person\'s dot on the takeover\'s greeting', async () => {
    const person = { id: 'theo', name: 'Theo', initial: 'T', colour: '#4A7FC1' }
    const wrapper = await mountSuspended(MonthClassicView, { props: props({ specialDays: { tiles: [], takeover: { ...takeover, person } } }) })

    const dot = wrapper.find('.side [data-testid="greeting"] [data-testid="special-person"]')
    expect(dot.attributes('data-variant')).toBe('dot')
    expect(dot.attributes('data-person')).toBe('theo')
  })

  it('pins the grid to another month while the column stays on today', async () => {
    const wrapper = await mountSuspended(MonthClassicView, { props: props({ month: '2026-12' }) })

    expect(wrapper.find('[data-testid="month-title"]').text()).toBe('December 2026')
    expect(wrapper.find('[data-testid="today-number"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-testid="panel-day"]')[0]!.attributes('data-date')).toBe('2026-10-28')
  })
})

describe('MonthClassicView portrait', () => {
  it('stacks the title, the band with the card and today, the weeks and a strip of three days', async () => {
    const wrapper = await mountSuspended(MonthClassicView, { props: props({ stage: portraitStage }) })

    expect(wrapper.find('.view').classes()).toContain('portrait')
    const band = wrapper.find('[data-testid="today-band"]')
    expect(band.find('[data-testid="weather-card"]').exists()).toBe(true)
    expect(band.find('[data-testid="panel-day"]').attributes('data-date')).toBe('2026-10-28')
    const strip = wrapper.find('[data-testid="next-days"]')
    expect(strip.findAll('[data-testid="panel-day"]').map(day => day.attributes('data-date'))).toEqual(['2026-10-29', '2026-10-30', '2026-10-31'])
    expect(strip.find('[data-testid="day-weather"]').text()).toBe('13°')
    expect(wrapper.find('[data-testid="panel"]').exists()).toBe(false)
  })

  it('draws timed rows without their times, and with six lanes', async () => {
    const wrapper = await mountSuspended(MonthClassicView, { props: props({ stage: portraitStage }) })

    expect(wrapper.find('[data-kind="timed"] .time').exists()).toBe(false)
    expect(wrapper.find('.week').attributes('style')).toContain('--lanes: 6')
  })

  it('puts the greeting above the card in the band', async () => {
    const wrapper = await mountSuspended(MonthClassicView, { props: props({ stage: portraitStage, specialDays: { tiles: [], takeover } }) })

    const html = wrapper.find('[data-testid="today-band"]').element.innerHTML
    expect(html.indexOf('data-testid="greeting"')).toBeLessThan(html.indexOf('data-testid="weather-card"'))
  })

  it('leaves the band as today\'s list alone with no weather', async () => {
    const wrapper = await mountSuspended(MonthClassicView, { props: props({ stage: portraitStage, weather: null }) })

    expect(wrapper.find('[data-testid="weather-card"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="today-band"]').classes()).toContain('alone')
  })
})

describe('MonthClassicView pane options', () => {
  it('leaves out the column, or the band and the strip, with the sidebar off', async () => {
    const landscapeBare = await mountSuspended(MonthClassicView, { props: props({ paneOptions: options({ show_sidebar: false }) }) })
    const portraitBare = await mountSuspended(MonthClassicView, { props: props({ stage: portraitStage, paneOptions: options({ show_sidebar: false }) }) })

    for (const wrapper of [landscapeBare, portraitBare]) {
      expect(wrapper.find('[data-testid="panel"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="today-band"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="next-days"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="weather-card"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="month-title"]').exists()).toBe(true)
    }
  })

  it('draws the greeting in a header row, with the title, when the sidebar is off', async () => {
    const wrapper = await mountSuspended(MonthClassicView, { props: props({ specialDays: { tiles: [], takeover }, paneOptions: options({ show_sidebar: false }) }) })

    expect(wrapper.find('.head [data-testid="greeting"]').text()).toBe('Happy Halloween!')
    expect(wrapper.find('.head [data-testid="month-title"]').exists()).toBe(true)
  })

  it('leaves out the title when asked', async () => {
    const wrapper = await mountSuspended(MonthClassicView, { props: props({ paneOptions: options({ show_title: false }) }) })

    expect(wrapper.find('[data-testid="month-title"]').exists()).toBe(false)
  })

  it('fills the timed rows only, with the dot kept and the lists plain', async () => {
    vi.mocked(eventFill).mockClear()
    const wrapper = await mountSuspended(MonthClassicView, { props: props({ paneOptions: options({ fill_events: true }) }) })

    const timed = wrapper.findAll('[data-kind="timed"]')
    expect(timed.every(row => row.classes('filled'))).toBe(true)
    expect(timed[0]!.find('.dot').exists()).toBe(true)
    expect(vi.mocked(eventFill)).toHaveBeenCalledTimes(timed.length)
    expect(wrapper.findAll('[data-kind="panel"]').some(row => row.classes('filled'))).toBe(false)
  })

  it('drops the dots of filled rows with the initials off, and keeps the bars\'', async () => {
    const wrapper = await mountSuspended(MonthClassicView, { props: props({ paneOptions: options({ fill_events: true, show_initials: false }) }) })

    expect(wrapper.find('[data-kind="timed"] .dot').exists()).toBe(false)
    expect(wrapper.find('[data-kind="bar"] .dot').exists()).toBe(true)
  })

  it('keeps the dots with the initials off when the events are not filled', async () => {
    const wrapper = await mountSuspended(MonthClassicView, { props: props({ paneOptions: options({ show_initials: false }) }) })

    expect(wrapper.find('[data-kind="timed"] .dot').exists()).toBe(true)
  })

  it('lets titles wrap where there is room, in the grid and the column', async () => {
    const wrapper = await mountSuspended(MonthClassicView, { props: props({ paneOptions: options({ wrap_titles: true }) }) })

    expect(wrapper.findAll('.tall').length).toBeGreaterThan(0)
    expect(wrapper.find('[data-testid="panel"][data-wrap-box]').exists()).toBe(true)
  })
})
