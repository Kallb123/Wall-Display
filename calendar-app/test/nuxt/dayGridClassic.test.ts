import { afterEach, describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import DayGridView from '~/components/views/DayGridView.vue'
import { NO_SPECIAL_DAYS } from '~/utils/views'
import type { ViewProps } from '~/utils/views'
import { DEFAULT_PANE_OPTIONS } from '../../shared/layouts'
import type { DayGrid } from '../../shared/layouts'
import { ALL_SOFT } from '../../shared/styles'
import type { CalendarEvent } from '../../shared/types/events'

// The Classic day grid (PR 5.7d) on its own, at Wed 28 Oct 2026 (London is UTC):
// the same component as Soft with Classic's markup. Which day holds which event
// is tested with the layout engine, and the sizes in test/unit/display; this is
// that the Classic drawing says what the engine says.

const NOW = new Date('2026-10-28T09:41:00Z')

const mum = { id: 'mum', name: 'Mum', initial: 'M', colour: '#C67139' }
const dad = { id: 'dad', name: 'Dad', initial: 'D', colour: '#5F94C4' }
const event = (id: number, overrides: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id, calendar_id: 'family', title: `Event ${id}`, display_title: `Event ${id}`, icon: null, location: null,
  start: '2026-10-29T14:00:00Z', end: '2026-10-29T15:00:00Z', all_day: false, start_date: null, end_date: null, people: [mum],
  ...overrides,
})

const grid = (overrides: Partial<DayGrid> = {}): DayGrid => ({ rows: 2, columns: 4, start: 'week', ...overrides })

const props = (overrides: Partial<ViewProps> = {}): ViewProps => ({
  view: 'custom', stage: { width: 2560, height: 1440, orientation: 'landscape' }, dayGrid: grid(), styles: { ...ALL_SOFT, days: 'classic' }, events: [], now: NOW, timezone: 'Europe/London', month: '2026-10', weekOf: '2026-10-28', weekHours: { from: 7, to: 21 }, dayParts: { afternoon: 12, evening: 17 }, weekStart: 'monday', weather: null, specialDays: NO_SPECIAL_DAYS, ...overrides,
})

const mounted: { unmount: () => void }[] = []
async function open(overrides: Partial<ViewProps> = {}) {
  const wrapper = await mountSuspended(DayGridView, { props: props(overrides) })
  mounted.push(wrapper)
  return wrapper
}
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
})

type Wrapper = Awaited<ReturnType<typeof open>>
const tile = (wrapper: Wrapper, date: string) => wrapper.find(`[data-testid="day-tile"][data-date="${date}"]`)

describe('Classic DayGridView', () => {
  it('says its style, and draws ruled cells with no gap', async () => {
    const wrapper = await open()
    const cells = wrapper.findAll('[data-testid="day-tile"]')

    expect(wrapper.find('[data-testid="day-grid-view"]').attributes('data-style')).toBe('classic')
    expect(cells).toHaveLength(8)
    // A rule above every cell below the first row and beside every cell right of the first column.
    expect(cells.map(cell => cell.classes().filter(name => name.startsWith('rule-')))).toEqual([
      [], ['rule-left'], ['rule-left'], ['rule-left'],
      ['rule-top'], ['rule-top', 'rule-left'], ['rule-top', 'rule-left'], ['rule-top', 'rule-left'],
    ])
    expect(wrapper.find('[data-testid="day-grid-view"]').attributes('style')).toContain('--grid-gap: 0px')
  })

  it('draws a dot, the time and the title for a timed event, and no badge', async () => {
    const wrapper = await open({ events: [event(1, { people: [mum, dad] })] })
    const line = tile(wrapper, '2026-10-29').find('[data-testid="event"]')

    expect(line.findAll('.dot')).toHaveLength(2)
    expect(line.find('.badge').exists()).toBe(false)
    expect(line.find('.time').text()).toBe('14:00')
    expect(line.find('.name').text()).toBe('Event 1')
    expect(line.classes()).not.toContain('bar')
  })

  it('draws an all-day event as a bar with pill ends where it starts and ends and flat ones where it goes on', async () => {
    const wrapper = await open({ events: [event(1, { all_day: true, start_date: '2026-10-29', end_date: '2026-10-31', start: '2026-10-29T00:00:00Z', end: '2026-10-31T00:00:00Z' })] })
    // Thursday ends the first row and Friday starts the next, so there is a part in each.
    const [bar, rest] = wrapper.findAll('[data-testid="event"]')

    expect(bar!.classes()).toContain('bar')
    expect(bar!.find('.time').exists()).toBe(false)
    expect(bar!.attributes('style')).toContain('grid-column: 4 / span 1')
    expect(bar!.attributes('style')).toContain('border-radius: 999px var(--classic-bar-end) var(--classic-bar-end) 999px')
    expect(rest!.attributes('style')).toContain('grid-column: 1 / span 1')
    expect(rest!.attributes('style')).toContain('border-radius: var(--classic-bar-end) 999px 999px var(--classic-bar-end)')
  })

  it('draws one veil for a run of past days, and none inside the cells', async () => {
    const wrapper = await open()
    const veils = wrapper.findAll('[data-testid="veil"]')

    // Monday and Tuesday of a grid that starts at the week's beginning are one run.
    expect(veils).toHaveLength(1)
    expect(veils[0]!.attributes('style')).toContain('grid-column: 1 / span 2')
    expect(tile(wrapper, '2026-10-26').find('[data-testid="veil"]').exists()).toBe(false)
    expect(tile(wrapper, '2026-10-26').attributes('data-past')).toBe('true')
  })

  it('starts a new veil in each row', async () => {
    const wrapper = await open({ dayGrid: grid({ rows: 2, columns: 2 }), now: new Date('2026-10-31T09:41:00Z') })
    const veils = wrapper.findAll('[data-testid="veil"]')

    // Mon and Tue are row 1, Wed and Thu row 2, and today (Sat) is the next row's, off the grid.
    expect(veils.map(veil => veil.attributes('style'))).toEqual([expect.stringContaining('grid-row: 1'), expect.stringContaining('grid-row: 2')])
  })

  it('leaves the dim to the veil on a past day, and dims what is over on today', async () => {
    const wrapper = await open({
      dayGrid: grid({ start: 'today' }),
      events: [event(1, { start: '2026-10-28T08:00:00Z', end: '2026-10-28T09:00:00Z' }), event(2, { start: '2026-10-28T12:00:00Z', end: '2026-10-28T13:00:00Z' })],
    })
    const lines = tile(wrapper, '2026-10-28').findAll('[data-testid="event"]')

    expect(lines.map(line => line.classes().includes('past'))).toEqual([true, false])

    const earlier = await open({ events: [event(3, { start: '2026-10-26T08:00:00Z', end: '2026-10-26T09:00:00Z' })] })
    expect(tile(earlier, '2026-10-26').find('[data-testid="event"]').classes()).not.toContain('past')
  })

  it('fills a timed line as a strip with fill_events, and keeps the dot unless the initials are off', async () => {
    const filled = await open({ events: [event(1)], paneOptions: { ...DEFAULT_PANE_OPTIONS, fill_events: true } })
    const line = tile(filled, '2026-10-29').find('[data-testid="event"]')

    expect(line.classes()).toContain('filled')
    expect(line.attributes('style')).toContain('--card-ring')
    expect(line.find('.dot').exists()).toBe(true)

    const plain = await open({ events: [event(1)], paneOptions: { ...DEFAULT_PANE_OPTIONS, fill_events: true, show_initials: false } })
    expect(tile(plain, '2026-10-29').find('[data-testid="event"] .dot').exists()).toBe(false)
  })

  it('holds the events of its height and counts the rest in "+N more"', async () => {
    // A 4 by 2 grid in a pane of minimum tiles: 264px a cell is four lines, or three and "+N more".
    const events = Array.from({ length: 7 }, (_, index) => event(index + 1, { start: `2026-10-29T0${index + 1}:00:00Z`, end: `2026-10-29T0${index + 1}:30:00Z` }))
    const wrapper = await open({ stage: { width: 1280, height: 528, orientation: 'landscape' }, pane: true, events })
    const cell = tile(wrapper, '2026-10-29')

    expect(cell.findAll('[data-testid="event"]')).toHaveLength(3)
    expect(cell.find('[data-testid="more"]').text()).toBe('+4 more')
    expect(cell.find('[data-testid="tile-count"]').text()).toBe('7 events')
  })

  it('has a margin on a stage and none in a pane', async () => {
    expect((await open()).find('[data-testid="day-grid-view"]').attributes('style')).toContain('--grid-padding: 24px')
    expect((await open({ pane: true })).find('[data-testid="day-grid-view"]').attributes('style')).toContain('--grid-padding: 0px')
  })

  it('leaves Soft alone when the style is Soft', async () => {
    const wrapper = await open({ styles: ALL_SOFT, events: [event(1)] })

    expect(wrapper.find('[data-testid="day-grid-view"]').attributes('data-style')).toBe('soft')
    expect(wrapper.find('.dot').exists()).toBe(false)
    expect(wrapper.find('.badge').exists()).toBe(true)
    expect(wrapper.find('.tint').exists()).toBe(false)
  })

  it('draws a dot in the person\'s colour for a linked day, and none for an unlinked one', async () => {
    const theo = { id: 'theo', name: 'Theo', initial: 'T', colour: '#4A7FC1' }
    const linked = { id: 'bday', name: 'Birthday', palette: 'warm', tile_art: null, person: theo } as never
    const plain = { id: 'pumpkin', name: 'Pumpkin day', palette: 'night', tile_art: null, person: null } as never
    const wrapper = await open({ specialDays: { tiles: [{ date: '2026-10-31', days: [linked] }, { date: '2026-10-30', days: [plain] }], takeover: null } })

    const dot = tile(wrapper, '2026-10-31').find('[data-testid="special-person"]')
    expect(dot.attributes('data-variant')).toBe('dot')
    expect(dot.attributes('data-person')).toBe('theo')
    expect(dot.attributes('style')).toContain('background: #4A7FC1')
    expect(dot.text()).toBe('')
    expect(tile(wrapper, '2026-10-30').find('[data-testid="special-person"]').exists()).toBe(false)
  })
})
