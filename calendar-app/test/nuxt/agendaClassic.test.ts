import { describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import AgendaClassicView from '~/components/views/AgendaClassicView.vue'
import { eventFill } from '~/utils/eventFill'
import { personFill } from '~/utils/themes'
import { NO_SPECIAL_DAYS } from '~/utils/views'
import type { ViewProps } from '~/utils/views'
import { DEFAULT_PANE_OPTIONS } from '../../shared/layouts'
import type { Takeover } from '../../shared/special-days'
import type { CalendarEvent } from '../../shared/types/events'
import type { WeatherSnapshot } from '../../shared/weather'

// The Classic agenda's structure, for Wed 28 Oct 2026. The engine is covered by
// test/unit/display/agenda.test.ts and agendaClassic.test.ts, the drawing by
// test/visual/classic-agenda.spec.ts.

const NOW = new Date('2026-10-28T09:41:00Z')

const weather: WeatherSnapshot = {
  current: { condition: 'rainy', temperature: 12.4 },
  daily: [
    { date: '2026-10-28', condition: 'rainy', high: 14, low: 8 },
    { date: '2026-10-29', condition: 'partlycloudy', high: 13, low: 7 },
    { date: '2026-10-30', condition: 'sunny', high: 12, low: 5 },
  ],
  hourly: [],
  temperature_unit: '°C',
  updated_at: NOW.toISOString(),
}

const person = (id: string, colour: string) => ({ id, name: id, initial: id[0]!.toUpperCase(), colour })

const timed = (id: number, start: string, people = [person('isla', '#D27FA0')]): CalendarEvent => ({
  id, calendar_id: 'family', title: `Event ${id}`, display_title: `Event ${id}`, icon: null, location: null, start: `2026-10-28T${start}:00.000Z`, end: `2026-10-28T${start.slice(0, 2)}:59:00.000Z`, all_day: false, start_date: null, end_date: null, people,
})

const allDay: CalendarEvent = { ...timed(9, '00:00'), title: 'Half term', display_title: 'Half term', all_day: true, start: '2026-10-28T00:00:00.000Z', end: '2026-10-29T00:00:00.000Z', start_date: '2026-10-28', end_date: '2026-10-29' }

const props = (overrides: Partial<ViewProps> = {}): ViewProps => ({
  view: 'agenda', stage: { width: 2560, height: 1440, orientation: 'landscape' }, events: [], now: NOW, timezone: 'Europe/London', month: '2026-10', weekStart: 'monday', weekOf: '2026-10-28', weekHours: { from: 7, to: 21 }, dayParts: { afternoon: 12, evening: 17 }, weather: null, specialDays: NO_SPECIAL_DAYS, ...overrides,
})

// The test DOM drops a gradient it cannot parse (color-mix), so what a row was filled with is read from what `eventFill` was handed.
vi.mock('~/utils/eventFill', { spy: true })

describe('AgendaClassicView', () => {
  it('is Classic, with a list for today and one for tomorrow, and the clock in its own column', async () => {
    const wrapper = await mountSuspended(AgendaClassicView, { props: props({ events: [allDay, timed(1, '12:00'), timed(2, '15:00')] }) })

    expect(wrapper.find('[data-testid="agenda-view"]').attributes('data-style')).toBe('classic')
    expect(wrapper.find('[data-testid="day-today"] h2').text()).toBe('Today')
    expect(wrapper.find('[data-testid="day-tomorrow"] h2').text()).toBe('Tomorrow')
    expect(wrapper.find('[data-testid="clock-time"]').text()).toBe('09:41')
    expect(wrapper.find('[data-testid="day-today"] [data-testid="clock-time"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="day-today"]').text()).toContain('Wednesday 28 October')
    // The all-day row first with its label, then the timed ones with the marker between the started and the not.
    const today = wrapper.find('[data-testid="day-today"]')
    expect(today.findAll('[data-testid="event-title"]').map(title => title.text())).toEqual(['Half term', 'Event 1', 'Event 2'])
    expect(today.find('[data-testid="all-day-label"]').text()).toBe('All day')
    expect(today.findAll('[data-testid="event-time"]').map(time => time.text())).toEqual(['12:00', '15:00'])
    expect(today.find('[data-testid="now-marker"]').text()).toBe('Now')
    expect(today.findAll('.dot')).toHaveLength(3)
  })

  it('shows an empty day, and "+N more" past the Classic limit', async () => {
    const many = Array.from({ length: 14 }, (_, index) => timed(100 + index, `${String(10 + (index % 12)).padStart(2, '0')}:00`))
    const wrapper = await mountSuspended(AgendaClassicView, { props: props({ events: many }) })

    expect(wrapper.find('[data-testid="day-tomorrow"] [data-testid="empty-day"]').text()).toContain('Nothing planned')
    // Twelve rows fit, the last of them "+N more".
    expect(wrapper.find('[data-testid="day-today"]').findAll('[data-testid="event"]')).toHaveLength(11)
    expect(wrapper.find('[data-testid="day-today"] [data-testid="more"]').text()).toBe('+3 more')
  })

  it('draws the weather card and the forecast beside the dates, and leaves the card out with no weather', async () => {
    const wrapper = await mountSuspended(AgendaClassicView, { props: props({ weather }) })

    expect(wrapper.find('[data-testid="weather-temperature"]').text()).toBe('12°')
    expect(wrapper.find('[data-testid="weather-condition"]').text()).toBe('Rain')
    expect(wrapper.find('[data-testid="weather-range"]').text()).toBe('High 14° · Low 8°')
    expect(wrapper.findAll('[data-testid="weather-forecast-day"]').map(day => day.text())).toEqual(['Thu13° / 7°', 'Fri12° / 5°'])
    expect(wrapper.findAll('[data-testid="agenda-weather"]').map(line => line.text())).toEqual(['14°', '13°'])

    await wrapper.setProps({ weather: null })

    expect(wrapper.find('[data-testid="weather-card"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="agenda-weather"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="clock-time"]').exists()).toBe(true)
  })

  it('keeps the card but drops the forecast beside the dates when the pane\'s weather_on_dates is off', async () => {
    const wrapper = await mountSuspended(AgendaClassicView, { props: props({ weather, paneOptions: { ...DEFAULT_PANE_OPTIONS, weather_on_dates: false } }) })

    expect(wrapper.find('[data-testid="agenda-weather"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="weather-card"]').exists()).toBe(true)
  })

  it('puts a takeover\'s greeting between the clock and the card, outside both lists', async () => {
    const takeover = { greeting: 'Happy Halloween!' } as Takeover
    const wrapper = await mountSuspended(AgendaClassicView, { props: props({ weather, specialDays: { tiles: [], takeover } }) })

    expect(wrapper.find('[data-testid="greeting"]').text()).toBe('Happy Halloween!')
    expect(wrapper.find('[data-testid="day-today"] [data-testid="greeting"]').exists()).toBe(false)
    const order = wrapper.find('aside').element.children
    expect([...order].map(element => element.getAttribute('data-testid'))).toEqual(['clock-time', 'greeting', 'weather-card'])
  })

  it('fills timed rows with the person\'s fill and keeps the dots, and drops them with show_initials off', async () => {
    const people = [person('isla', '#D27FA0'), person('theo', '#5F94C4')]
    const events = [allDay, timed(1, '12:00', people)]
    const filled = { ...DEFAULT_PANE_OPTIONS, fill_events: true }
    const wrapper = await mountSuspended(AgendaClassicView, { props: props({ events, paneOptions: filled }) })

    const strip = wrapper.find('[data-testid="day-today"] [data-testid="event"].filled')
    expect(strip.exists()).toBe(true)
    expect(strip.attributes('style')).toContain(`--ring: ${personFill(people[0]!.colour)}`)
    expect(vi.mocked(eventFill).mock.calls.at(-1)![0]).toEqual(people)
    expect(strip.findAll('.dot')).toHaveLength(2)
    // The all-day row is plain.
    expect(wrapper.find('[data-testid="event"].all-day').classes()).not.toContain('filled')

    await wrapper.setProps({ paneOptions: { ...filled, show_initials: false } })

    expect(wrapper.findAll('.dot')).toHaveLength(0)
  })

  it('marks plain rows as not filled when fill_events is off', async () => {
    const wrapper = await mountSuspended(AgendaClassicView, { props: props({ events: [timed(1, '12:00')] }) })

    expect(wrapper.find('[data-testid="event"]').classes()).not.toContain('filled')
    expect(wrapper.find('[data-testid="event"]').attributes('style')).toBeUndefined()
  })

  it('stacks the lists on the portrait stage, clock first', async () => {
    const wrapper = await mountSuspended(AgendaClassicView, { props: props({ weather, stage: { width: 1440, height: 2560, orientation: 'portrait' } }) })

    expect(wrapper.find('[data-testid="agenda-view"]').classes()).toContain('portrait')
    expect(wrapper.find('[data-testid="day-today"]').classes()).toContain('portrait')
    expect(wrapper.find('aside').exists()).toBe(true)
  })

  it('dims a row that is over', async () => {
    const wrapper = await mountSuspended(AgendaClassicView, { props: props({ events: [timed(1, '07:00'), timed(2, '15:00')] }) })

    const rows = wrapper.findAll('[data-testid="day-today"] [data-testid="event"]')
    expect(rows[0]!.classes()).toContain('past')
    expect(rows[1]!.classes()).not.toContain('past')
  })
})
