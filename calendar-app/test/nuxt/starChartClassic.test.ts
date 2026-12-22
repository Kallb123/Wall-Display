import { afterEach, describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import StarChartView from '~/components/views/StarChartView.vue'
import { NO_SPECIAL_DAYS } from '~/utils/views'
import type { ViewProps } from '~/utils/views'
import { DEFAULT_PANE_OPTIONS } from '../../shared/layouts'
import type { StarGrid } from '../../shared/layouts'
import { ALL_SOFT } from '../../shared/styles'
import type { StarChart, StarChartPerson } from '../../shared/stars'

// The Classic star chart (PR 5.7d) on its own, at Wed 11 Nov 2026 (London is UTC):
// the same component as Soft with Classic's markup. What each section holds is the
// layout engine's and the sizes are tested in test/unit/display; this is that the
// Classic drawing says it.

const NOW = new Date('2026-11-11T09:41:00Z')

const person = (id: string, overrides: Partial<StarChartPerson> = {}): StarChartPerson => ({
  id, name: id.toUpperCase(), initial: id[0]!.toUpperCase(), colour: '#C67139', period: 'week', goal: null, ...overrides,
})

const chart = (people: StarChartPerson[], counts: StarChart['counts'] = {}): StarChart => ({ people, counts })

const grid = (overrides: Partial<StarGrid> = {}): StarGrid => ({ rows: 1, columns: 3, ...overrides })

const props = (overrides: Partial<ViewProps> = {}): ViewProps => ({
  view: 'custom', stage: { width: 2560, height: 1440, orientation: 'landscape' }, starGrid: grid(), styles: { ...ALL_SOFT, stars: 'classic' }, stars: chart([person('ann', { goal: 5 })], { ann: { '2026-11-11': 3 } }), events: [], now: NOW, timezone: 'Europe/London', month: '2026-11', weekOf: '2026-11-11', weekHours: { from: 7, to: 21 }, dayParts: { afternoon: 12, evening: 17 }, weekStart: 'monday', weather: null, specialDays: NO_SPECIAL_DAYS, ...overrides,
})

const mounted: { unmount: () => void }[] = []
async function open(overrides: Partial<ViewProps> = {}) {
  const wrapper = await mountSuspended(StarChartView, { props: props(overrides) })
  mounted.push(wrapper)
  return wrapper
}
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
})

const takeover = (greeting: string | null) => ({ tiles: [], takeover: { id: 'halloween', name: 'Halloween', date: '2026-11-11', greeting, palette: 'night', animation: null, full_art: null, extra_art: null, full_art_portrait: null, extra_art_portrait: null, person: null } as never })

describe('Classic StarChartView', () => {
  it('says its style and draws a ruled section for each person, with a dot for the initial', async () => {
    const wrapper = await open({ stars: chart([person('ann', { goal: 5 }), person('bo'), person('cy')]) })
    const cards = wrapper.findAll('[data-testid="star-card"]')

    expect(wrapper.find('[data-testid="star-chart-view"]').attributes('data-style')).toBe('classic')
    expect(cards.map(card => card.classes().filter(name => name.startsWith('rule-')))).toEqual([[], ['rule-left'], ['rule-left']])
    expect(cards[0]!.find('.dot').exists()).toBe(true)
    expect(cards[0]!.find('.badge').exists()).toBe(false)
    expect(cards[0]!.find('[data-testid="star-name"]').text()).toBe('ANN')
  })

  it('stacks the sections down a column with a rule above each but the first', async () => {
    const wrapper = await open({ starGrid: grid({ rows: 3, columns: 1 }), stars: chart([person('ann'), person('bo'), person('cy')]) })

    expect(wrapper.findAll('[data-testid="star-card"]').map(card => card.classes().filter(name => name.startsWith('rule-')))).toEqual([[], ['rule-top'], ['rule-top']])
  })

  it('draws a tick disc beside the name of a person who has reached the goal, and only then', async () => {
    const wrapper = await open({ stars: chart([person('ann', { goal: 3 }), person('bo', { goal: 5 })], { ann: { '2026-11-11': 3 }, bo: { '2026-11-11': 3 } }) })
    const [reached, short] = wrapper.findAll('[data-testid="star-card"]')

    expect(reached!.attributes('data-reached')).toBe('true')
    expect(reached!.find('[data-testid="star-reached"]').exists()).toBe(true)
    expect(short!.find('[data-testid="star-reached"]').exists()).toBe(false)
  })

  it('outlines the rest of the goal, with the stroke set from the icon\'s size', async () => {
    const wrapper = await open()
    const icons = wrapper.findAll('[data-testid="star-icon"]')

    expect(icons.map(icon => icon.classes().includes('filled'))).toEqual([true, true, true, false, false])
    expect(icons[0]!.attributes('style')).toContain('stroke-width')
  })

  it('draws a bar for a goal over ten', async () => {
    const wrapper = await open({ stars: chart([person('ann', { goal: 20 })], { ann: { '2026-11-11': 12 } }) })

    expect(wrapper.find('[data-testid="star-bar"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="star-icon"]').exists()).toBe(false)
  })

  it('shows the greeting of a takeover under the title, and not without the title', async () => {
    const shown = await open({ specialDays: takeover('Happy Halloween!') })
    expect(shown.find('[data-testid="star-title"] [data-testid="greeting"]').text()).toBe('Happy Halloween!')
    expect(shown.find('[data-testid="star-title"] .range').text()).not.toContain('This week')

    const hidden = await open({ specialDays: takeover('Happy Halloween!'), paneOptions: { ...DEFAULT_PANE_OPTIONS, show_title: false } })
    expect(hidden.find('[data-testid="greeting"]').exists()).toBe(false)
  })

  it('keeps the title\'s height for the takeover, and has no greeting without one', async () => {
    expect((await open({ specialDays: takeover('Hi') })).find('[data-testid="star-chart-view"]').attributes('style')).toContain('--title-height: 176px')
    expect((await open({ specialDays: takeover(null) })).find('[data-testid="greeting"]').exists()).toBe(false)
    expect((await open()).find('[data-testid="star-chart-view"]').attributes('style')).toContain('--title-height: 112px')
    expect((await open({ stage: { width: 1440, height: 2560, orientation: 'portrait' } })).find('[data-testid="star-chart-view"]').attributes('style')).toContain('--title-height: 100px')
  })

  it('has a margin on a stage and none in a pane', async () => {
    expect((await open()).find('[data-testid="star-chart-view"]').attributes('style')).toContain('--grid-padding: 24px')
    expect((await open({ pane: true })).find('[data-testid="star-chart-view"]').attributes('style')).toContain('--grid-padding: 0px')
  })

  it('draws no greeting in Soft, whatever the takeover', async () => {
    const wrapper = await open({ styles: ALL_SOFT, specialDays: takeover('Happy Halloween!') })

    expect(wrapper.find('[data-testid="greeting"]').exists()).toBe(false)
    expect(wrapper.find('.badge').exists()).toBe(true)
    expect(wrapper.find('[data-testid="star-reached"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="star-chart-view"]').attributes('style')).toContain('--title-height: 84px')
  })
})
