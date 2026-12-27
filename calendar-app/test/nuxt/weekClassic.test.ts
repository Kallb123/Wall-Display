import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WeekView from '~/components/views/WeekView.vue'
import CustomLayoutView from '~/components/views/CustomLayoutView.vue'
import { premadeLayoutFor } from '../../shared/premade-layouts'
import { fixtureEvents } from '../helpers/fixtureEvents'
import { NO_SPECIAL_DAYS } from '~/utils/views'
import { resolveStyles } from '../../shared/styles'
import { weekBlockStyle } from '~/utils/weekView'
import type { ViewProps } from '~/utils/views'
import type { CalendarEvent } from '../../shared/types/events'
import type { WeatherSnapshot } from '../../shared/weather'

// The Classic week (PR 5.7b): the same layout as the Soft week, so the same
// columns, blocks and bars, drawn with dots in place of badges, no tiles'
// backgrounds, one set of hour rules and a flat block in the person's fill. The
// picture is in test/visual/classic-week.spec.ts.

const NOW = new Date('2026-10-28T09:41:00Z')
const events = fixtureEvents()

const weather: WeatherSnapshot = {
  current: { condition: 'rainy', temperature: 12.4 },
  daily: [{ date: '2026-10-28', condition: 'rainy', high: 14, low: 8 }],
  hourly: [],
  temperature_unit: '°C',
  updated_at: NOW.toISOString(),
}

const props = (overrides: Partial<ViewProps> = {}): ViewProps => ({
  view: 'week', stage: { width: 2560, height: 1440, orientation: 'landscape' }, events, now: NOW, timezone: 'Europe/London', month: '2026-10', weekOf: '2026-10-28', weekHours: { from: 7, to: 21 }, dayParts: { afternoon: 12, evening: 17 }, weekStart: 'monday', weather: null, specialDays: NO_SPECIAL_DAYS, styles: resolveStyles('soft', { week: 'classic' }), ...overrides,
})

const people = [
  { id: 'mum', name: 'Mum', initial: 'M', colour: '#C67139' },
  { id: 'dad', name: 'Dad', initial: 'D', colour: '#7A8A5E' },
]
const event = (id: number, overrides: Partial<CalendarEvent>): CalendarEvent => ({
  id, calendar_id: 'family', title: `Event ${id}`, display_title: `Event ${id}`, icon: null, location: null,
  start: '2026-10-28T14:00:00Z', end: '2026-10-28T15:00:00Z', all_day: false, start_date: null, end_date: null, people: [people[0]!],
  ...overrides,
})

describe('the Classic week', () => {
  it('says so on its root, and the Soft week does not', async () => {
    expect((await mountSuspended(WeekView, { props: props() })).find('[data-testid="week-view"]').attributes('data-style')).toBe('classic')
    expect((await mountSuspended(WeekView, { props: props({ styles: undefined }) })).find('[data-testid="week-view"]').attributes('data-style')).toBe('soft')
  })

  it('draws the same seven columns, today once, and the veil over the past days', async () => {
    const wrapper = await mountSuspended(WeekView, { props: props() })

    const tiles = wrapper.findAll('[data-testid="day-tile"]')
    expect(tiles.map(day => day.attributes('data-date'))).toHaveLength(7)
    expect(tiles.filter(day => day.attributes('data-today') === 'true').map(day => day.attributes('data-date'))).toEqual(['2026-10-28'])
    expect(wrapper.findAll('[data-testid="veil"]')).toHaveLength(1)
    // A column is tinted by a custom property, not given a background of its own.
    expect(tiles[2]!.attributes('style')).toContain('--tint: var(--today-cell)')
    expect(tiles[2]!.attributes('style')).not.toContain('background')
  })

  it('draws the rules once: under the head, and the hours across the week', async () => {
    const wrapper = await mountSuspended(WeekView, { props: props() })

    expect(wrapper.findAll('.head-rule')).toHaveLength(1)
    expect(wrapper.findAll('.hour-rules')).toHaveLength(1)
    expect(wrapper.findAll('.hour-rule')).toHaveLength(14)
  })

  it('has dots in place of badges, one for each person up to three, and no initials', async () => {
    const wrapper = await mountSuspended(WeekView, { props: props({ events: [event(1, { people }), event(2, { start: '2026-10-29', end: '2026-10-30', all_day: true, start_date: '2026-10-29', end_date: '2026-10-30' })] }) })

    expect(wrapper.findAll('.badge')).toHaveLength(0)
    const block = wrapper.find('[data-kind="block"]')
    expect(block.findAll('.dot')).toHaveLength(2)
    expect(wrapper.find('[data-kind="bar"]').findAll('.dot')).toHaveLength(1)
  })

  it('gives a block an 8px radius, and 3px where the scale cuts it off', async () => {
    const wrapper = await mountSuspended(WeekView, { props: props({ events: [event(1, {}), event(2, { start: '2026-10-29T05:00:00Z', end: '2026-10-29T08:00:00Z' })] }) })

    const [plain, cut] = wrapper.findAll('[data-kind="block"]')
    expect(plain!.attributes('style')).toContain('border-radius: 8px')
    expect(cut!.attributes('style')).toContain('border-radius: 3px 3px 8px 8px')
  })

  it('fills a block with a hard-stop gradient of its people\'s fills when it is shared', () => {
    const block = { top: 0, height: 60, track: 0, tracks: 1, clippedStart: false, clippedEnd: false, colour: '#C67139', people, event: {} } as never
    expect(weekBlockStyle(block, 840, true).background).toContain('linear-gradient')
    expect(weekBlockStyle({ ...(block as object), people: [people[0]] } as never, 840, true).background).not.toContain('linear-gradient')
    expect(weekBlockStyle({ ...(block as object), event: { style_colour: '#6BA368' } } as never, 840, true).background).not.toContain('linear-gradient')
  })

  it('shows the high only beside the date, with no weather when it is not asked for', async () => {
    const wrapper = await mountSuspended(WeekView, { props: props({ weather }) })

    expect(wrapper.find('[data-testid="day-weather"]').text()).toBe('14°')
    const off = await mountSuspended(WeekView, { props: props({ weather, weatherOnDates: { month: true, week: false, week_parts: true, agenda: true } }) })
    expect(off.findAll('[data-testid="day-weather"]')).toHaveLength(0)
  })

  it('puts a takeover\'s greeting under the title without a size of its own', async () => {
    const wrapper = await mountSuspended(WeekView, { props: props({ specialDays: { ...NO_SPECIAL_DAYS, takeover: { greeting: 'Happy Halloween!' } as never } }) })

    expect(wrapper.find('[data-testid="greeting"]').text()).toBe('Happy Halloween!')
    expect(wrapper.find('[data-testid="greeting"]').attributes('style')).toBeUndefined()
  })

  it('works with its pane options: no title and no hour labels', async () => {
    const wrapper = await mountSuspended(WeekView, { props: props({ paneOptions: { show_title: false, show_hours: false, fill_events: false, show_sidebar: true, show_initials: true, wrap_titles: false, show_locations: true } as never }) })

    expect(wrapper.find('[data-testid="week-title"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="gutter"]').exists()).toBe(false)
  })

  it('is the week pane of the week and photo view when the week is Classic', async () => {
    const wrapper = await mountSuspended(CustomLayoutView, { props: props({ view: 'week_photo', layout: premadeLayoutFor('week_photo', {}) }) })

    expect(wrapper.find('[data-testid="layout-pane-week"] [data-testid="week-view"]').attributes('data-style')).toBe('classic')
    expect(wrapper.find('[data-testid="week-title"]').text()).toContain('This week')
  })
})
