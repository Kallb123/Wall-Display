import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WeekPartsView from '~/components/views/WeekPartsView.vue'
import { fixtureEvents } from '../helpers/fixtureEvents'
import { NO_SPECIAL_DAYS } from '~/utils/views'
import { resolveStyles } from '../../shared/styles'
import type { ViewProps } from '~/utils/views'
import { DEFAULT_PANE_OPTIONS } from '../../shared/layouts'
import type { CalendarEvent } from '../../shared/types/events'
import type { WeatherSnapshot } from '../../shared/weather'

// The Classic week by part of day (PR 5.7b): the same layout as the Soft view,
// drawn with dots, ruled rows and the part we are in outlined, and with the
// lines a cell holds and the bars a head holds following the height of the box.
// The pictures are in test/visual/classic-week-parts.spec.ts.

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
  view: 'week_parts', stage: { width: 2560, height: 1440, orientation: 'landscape' }, events, now: NOW, timezone: 'Europe/London', month: '2026-10', weekOf: '2026-10-28', weekHours: { from: 7, to: 21 }, dayParts: { afternoon: 12, evening: 17 }, weekStart: 'monday', weather: null, specialDays: NO_SPECIAL_DAYS, styles: resolveStyles('soft', { week_parts: 'classic' }), ...overrides,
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
/** A timed event on Wed 28 Oct, London time being UTC. */
const at = (id: number, start: string) => event(id, { start: `2026-10-28T${start}:00Z`, end: `2026-10-28T${start.slice(0, 2)}:59:00Z` })
const trip = (id: number) => event(id, { all_day: true, start_date: '2026-10-28', end_date: '2026-10-29', start: '2026-10-28T00:00:00Z', end: '2026-10-29T00:00:00Z' })

type Wrapper = Awaited<ReturnType<typeof mountSuspended>>
const row = (wrapper: Wrapper, date: string) => wrapper.find(`[data-testid="day-row"][data-date="${date}"]`)
const cell = (wrapper: Wrapper, date: string, part: string) => row(wrapper, date).find(`[data-testid="part-cell"][data-part="${part}"]`)

describe('the Classic week by part of day', () => {
  it('says so on its root, and draws the same seven rows, three cells each, with today once', async () => {
    const wrapper = await mountSuspended(WeekPartsView, { props: props() })

    expect(wrapper.find('[data-testid="week-parts-view"]').attributes('data-style')).toBe('classic')
    const rows = wrapper.findAll('[data-testid="day-row"]')
    expect(rows).toHaveLength(7)
    expect(rows.filter(day => day.attributes('data-today') === 'true').map(day => day.attributes('data-date'))).toEqual(['2026-10-28'])
    expect(rows.every(day => day.findAll('[data-testid="part-cell"]').length === 3)).toBe(true)
    expect(wrapper.findAll('[data-testid="veil"]')).toHaveLength(1)
    // A row is tinted by a custom property, not a background of its own.
    expect(rows[2]!.attributes('style')).toContain('--tint: var(--today-cell)')
  })

  it('has the heading of the part we are in marked, and its outline', async () => {
    const wrapper = await mountSuspended(WeekPartsView, { props: props() })

    expect(wrapper.findAll('[data-testid="part-heading"].now').map(heading => heading.attributes('data-part'))).toEqual(['morning'])
    expect(wrapper.findAll('[data-testid="now-part"]')).toHaveLength(1)

    await wrapper.setProps(props({ now: new Date('2026-10-28T18:00:00Z') }))

    expect(wrapper.findAll('[data-testid="part-heading"].now').map(heading => heading.attributes('data-part'))).toEqual(['evening'])
  })

  it('has a dot in place of the initial on a line and on a head bar', async () => {
    const wrapper = await mountSuspended(WeekPartsView, { props: props({ events: [at(1, '08:30'), trip(2)] }) })

    expect(wrapper.findAll('.badge')).toHaveLength(0)
    expect(cell(wrapper, '2026-10-28', 'morning').find('[data-kind="line"] .dot').exists()).toBe(true)
    expect(row(wrapper, '2026-10-28').find('[data-kind="head"] .dot').exists()).toBe(true)
  })

  it('shapes a head bar round where its event starts and 8px where it carries on', async () => {
    const wrapper = await mountSuspended(WeekPartsView, { props: props({ events: [event(1, { all_day: true, start_date: '2026-10-27', end_date: '2026-10-30', start: '2026-10-27T00:00:00Z', end: '2026-10-30T00:00:00Z' })] }) })

    expect(row(wrapper, '2026-10-27').find('[data-kind="head"]').attributes('style')).toContain('border-radius: 999px 8px 8px 999px')
    expect(row(wrapper, '2026-10-28').find('[data-kind="head"]').attributes('style')).toContain('border-radius: 8px;')
    expect(row(wrapper, '2026-10-29').find('[data-kind="head"]').attributes('style')).toContain('border-radius: 8px 999px 999px 8px')
  })

  it('shows the high only beside the date', async () => {
    const wrapper = await mountSuspended(WeekPartsView, { props: props({ weather }) })

    expect(wrapper.find('[data-testid="day-weather"]').text()).toBe('14°')
  })

  it('holds four lines a cell and two head bars on the stage, as Soft does', async () => {
    const wrapper = await mountSuspended(WeekPartsView, { props: props({ events: [at(1, '08:00'), at(2, '08:30'), at(3, '09:00'), at(4, '09:30'), at(5, '10:00'), trip(6), trip(7), trip(8)] }) })

    expect(cell(wrapper, '2026-10-28', 'morning').findAll('[data-kind="line"]')).toHaveLength(3)
    expect(cell(wrapper, '2026-10-28', 'morning').find('[data-testid="more"]').text()).toBe('+2 more')
    expect(row(wrapper, '2026-10-28').findAll('[data-kind="head"]')).toHaveLength(2)
    expect(row(wrapper, '2026-10-28').find('[data-testid="head-more"]').text()).toBe('+1')
  })

  it('holds two lines a cell and one head bar in a short pane (mock 6n)', async () => {
    const wrapper = await mountSuspended(WeekPartsView, { props: props({ stage: { width: 1700, height: 1000, orientation: 'landscape' }, events: [at(1, '08:00'), at(2, '08:30'), at(3, '09:00'), trip(6), trip(7)] }) })

    expect(cell(wrapper, '2026-10-28', 'morning').findAll('[data-kind="line"]')).toHaveLength(1)
    expect(cell(wrapper, '2026-10-28', 'morning').find('[data-testid="more"]').text()).toBe('+2 more')
    expect(row(wrapper, '2026-10-28').findAll('[data-kind="head"]')).toHaveLength(1)
    expect(row(wrapper, '2026-10-28').find('[data-testid="head-more"]').text()).toBe('+1')
  })

  it('leaves the Soft view\'s counts alone in a short pane', async () => {
    const wrapper = await mountSuspended(WeekPartsView, { props: props({ styles: undefined, stage: { width: 1700, height: 1000, orientation: 'landscape' }, events: [at(1, '08:00'), at(2, '08:30'), at(3, '09:00'), at(4, '09:30')] }) })

    expect(wrapper.find('[data-testid="week-parts-view"]').attributes('data-style')).toBe('soft')
    expect(cell(wrapper, '2026-10-28', 'morning').findAll('[data-kind="line"]')).toHaveLength(4)
  })

  it('works with its pane options: no title, no dots on a filled line', async () => {
    const paneOptions = { ...DEFAULT_PANE_OPTIONS, show_title: false, fill_events: true, show_initials: false }
    const wrapper = await mountSuspended(WeekPartsView, { props: props({ paneOptions, events: [at(1, '08:30')] }) })

    expect(wrapper.find('[data-testid="week-title"]').exists()).toBe(false)
    const line = cell(wrapper, '2026-10-28', 'morning').find('[data-kind="line"]')
    expect(line.classes()).toContain('filled')
    expect(line.find('.dot').exists()).toBe(false)
  })
})
