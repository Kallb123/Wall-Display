import { afterEach, describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TodayView from '~/components/views/TodayView.vue'
import { NO_SPECIAL_DAYS } from '~/utils/views'
import type { ViewProps } from '~/utils/views'
import { DEFAULT_PANE_OPTIONS } from '../../shared/layouts'
import { ALL_SOFT } from '../../shared/styles'
import type { CalendarEvent } from '../../shared/types/events'
import type { WeatherSnapshot } from '../../shared/weather'

// The Today panel as a layout component, at Wed 28 Oct 2026 (London is UTC). What
// fits is tested in test/unit/display/todayPanel.test.ts; this is what is drawn.

const NOW = new Date('2026-10-28T09:41:00Z')

const weather: WeatherSnapshot = {
  current: { condition: 'rainy', temperature: 12.4 },
  daily: [{ date: '2026-10-28', condition: 'rainy', high: 14, low: 8 }, { date: '2026-10-29', condition: 'sunny', high: 13, low: 6 }],
  hourly: [],
  temperature_unit: '°C',
  updated_at: NOW.toISOString(),
}

const event = (id: number, overrides: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id, calendar_id: 'family', title: `Event ${id}`, display_title: `Event ${id}`, icon: null, location: null,
  start: '2026-10-28T14:00:00Z', end: '2026-10-28T15:00:00Z', all_day: false, start_date: null, end_date: null, people: [{ id: 'mum', name: 'Mum', initial: 'M', colour: '#C67139' }],
  ...overrides,
})

const props = (overrides: Partial<ViewProps> = {}): ViewProps => ({
  view: 'custom', stage: { width: 800, height: 1440, orientation: 'portrait' }, pane: true, events: [event(1)], now: NOW, timezone: 'Europe/London', month: '2027-03', weekOf: '2027-03-01', daysFrom: '2027-03-01', weekHours: { from: 7, to: 21 }, dayParts: { afternoon: 12, evening: 17 }, weekStart: 'monday', weather, specialDays: NO_SPECIAL_DAYS, ...overrides,
})

const mounted: { unmount: () => void }[] = []
async function open(overrides: Partial<ViewProps> = {}) {
  const wrapper = await mountSuspended(TodayView, { props: props(overrides) })
  mounted.push(wrapper)
  return wrapper
}
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
})

type Wrapper = Awaited<ReturnType<typeof open>>
const dates = (wrapper: Wrapper) => wrapper.findAll('[data-testid="panel-day"]').map(day => day.attributes('data-date'))

describe('TodayView', () => {
  it('lists the real today and the next three days, whatever is pinned', async () => {
    const wrapper = await open()

    expect(wrapper.find('[data-testid="panel-date"]').text()).toBe('28')
    expect(wrapper.find('[data-testid="weather-now"]').text()).toBe('12° · Rain')
    expect(dates(wrapper)).toEqual(['2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31'])
    expect(wrapper.findAll('[data-testid="event"]')).toHaveLength(1)
  })

  it('lists as many days as the pane asks for', async () => {
    expect(dates(await open({ paneOptions: { ...DEFAULT_PANE_OPTIONS, panel_days: 1 } }))).toEqual(['2026-10-28'])
    expect(dates(await open({ paneOptions: { ...DEFAULT_PANE_OPTIONS, panel_days: 7 } }))).toHaveLength(7)
  })

  it('puts the days beside the date in a wide pane, as many as fit', async () => {
    const wrapper = await open({ stage: { width: 1440, height: 640, orientation: 'landscape' } })

    expect(wrapper.find('[data-testid="today-view"]').classes()).toContain('wide')
    expect(dates(wrapper)).toEqual(['2026-10-28', '2026-10-29'])
  })

  it('draws the weather card over the lists in Classic', async () => {
    const wrapper = await open({ styles: { ...ALL_SOFT, today: 'classic' } })

    expect(wrapper.find('[data-testid="today-view"]').attributes('data-style')).toBe('classic')
    expect(wrapper.find('[data-testid="weather-temperature"]').text()).toBe('12°')
    expect(wrapper.find('[data-testid="panel-date"]').exists()).toBe(false)
    expect(dates(wrapper)).toHaveLength(4)
  })

  it('has no weather at all with the option off', async () => {
    const paneOptions = { ...DEFAULT_PANE_OPTIONS, show_weather: false }

    for (const styles of [ALL_SOFT, { ...ALL_SOFT, today: 'classic' as const }]) {
      const wrapper = await open({ paneOptions, styles })
      expect(wrapper.find('[data-testid="weather-now"], [data-testid="day-weather"], [data-testid="weather-card"]').exists()).toBe(false)
    }
  })

  it('greets on a takeover', async () => {
    const takeover = { greeting: 'Happy Halloween!', person: null } as never

    expect((await open({ specialDays: { tiles: [], takeover } })).find('[data-testid="greeting"]').text()).toBe('Happy Halloween!')
    expect((await open({ specialDays: { tiles: [], takeover }, styles: { ...ALL_SOFT, today: 'classic' } })).find('[data-testid="greeting"]').exists()).toBe(true)
  })
})
