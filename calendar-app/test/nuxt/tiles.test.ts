import { afterEach, describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TilesView from '~/components/views/TilesView.vue'
import CustomLayoutView from '~/components/views/CustomLayoutView.vue'
import { NO_SPECIAL_DAYS } from '~/utils/views'
import type { ViewProps } from '~/utils/views'
import { DEFAULT_PANE_OPTIONS } from '../../shared/layouts'
import type { CustomLayout } from '../../shared/layouts'
import { tileSchema } from '../../shared/tiles'
import type { EntityReading, WallTiles } from '../../shared/tiles'

// The tiles pane (issue 73), at Tue 15 Dec 2026 12:00 in London (UTC). Which
// tiles show and what each says is tested in test/unit/shared/tiles.test.ts;
// this is that the view draws them.

const NOW = new Date('2026-12-15T12:00:00Z')

const tile = (input: Record<string, unknown>) => tileSchema.parse(input)
const reading = (state: string, extra: Partial<EntityReading> = {}): EntityReading => ({ state, unit: null, attributes: {}, stale: false, ...extra })

const TILES: WallTiles = {
  tiles: [
    tile({ id: 'outside', label: 'Outside', entity_id: 'sensor.outside', icon: 'thermometer', colour: '#6F9CCB', decimals: 1 }),
    tile({ id: 'bins', label: 'Bins', entity_id: 'sensor.bins', icon: '🗑️', size: 'xl' }),
    tile({ id: 'washing', label: 'Washing', entity_id: 'sensor.washing', states: { on: 'Running' }, conditions: [{ type: 'state', not: ['off'] }] }),
    tile({ id: 'night', label: 'Door', entity_id: 'binary_sensor.door', conditions: [{ type: 'time', after: '22:00', before: '06:00' }] }),
  ],
  readings: {
    'sensor.outside': reading('4.26', { unit: '°C' }),
    'sensor.bins': reading('Tuesday', { stale: true }),
    'sensor.washing': reading('off'),
  },
}

const props = (overrides: Partial<ViewProps> = {}): ViewProps => ({
  view: 'custom', stage: { width: 2560, height: 480, orientation: 'landscape' }, tiles: TILES, events: [], now: NOW, timezone: 'Europe/London', month: '2026-12', weekOf: '2026-12-15', weekHours: { from: 7, to: 21 }, dayParts: { afternoon: 12, evening: 17 }, weekStart: 'monday', weather: null, specialDays: NO_SPECIAL_DAYS, ...overrides,
})

const mounted: { unmount: () => void }[] = []
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
})

async function open(overrides: Partial<ViewProps> = {}) {
  const wrapper = await mountSuspended(TilesView, { props: props(overrides) })
  mounted.push(wrapper)
  return wrapper
}

const ids = (wrapper: Awaited<ReturnType<typeof open>>) => wrapper.findAll('article').map(article => article.attributes('data-testid'))

describe('TilesView', () => {
  it('draws the tiles whose conditions hold, in order, with label, value and unit', async () => {
    const wrapper = await open()

    expect(ids(wrapper)).toEqual(['tile-outside', 'tile-bins'])
    const outside = wrapper.get('[data-testid="tile-outside"]')
    expect(outside.text()).toContain('Outside')
    expect(outside.get('[data-testid="tile-value"]').text()).toBe('4.3°C')
    expect(outside.get('.unit').text()).toBe('°C')
  })

  it('draws only the tiles its pane chose, in their own order, ignoring an id there is no tile for', async () => {
    const wrapper = await open({ paneOptions: { ...DEFAULT_PANE_OPTIONS, tile_ids: ['bins', 'gone', 'washing'] } })
    // The washing tile is chosen but its condition doesn't hold.
    expect(ids(wrapper)).toEqual(['tile-bins'])
  })

  it('tints the tile with its colour and scales it by its size', async () => {
    const wrapper = await open()

    expect(wrapper.get('[data-testid="tile-outside"]').attributes('style')).toContain('--tint: #6F9CCB')
    expect(wrapper.get('[data-testid="tile-outside"]').attributes('style') ?? '').not.toContain('zoom')
    expect(wrapper.get('[data-testid="tile-bins"]').attributes('style')).toContain('zoom: 1.5')
  })

  it('draws a named icon as an icon and an emoji as text', async () => {
    const wrapper = await open()

    expect(wrapper.find('[data-testid="tile-outside"] .icon svg').exists()).toBe(true)
    expect(wrapper.get('[data-testid="tile-bins"] .emoji').text()).toBe('🗑️')
  })

  it('fades a stale reading and marks it with a clock', async () => {
    const wrapper = await open()

    expect(wrapper.get('[data-testid="tile-bins"]').classes()).toContain('stale')
    expect(wrapper.find('[data-testid="tile-bins"] [data-testid="tile-stale"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="tile-outside"] [data-testid="tile-stale"]').exists()).toBe(false)
  })

  it('brings a tile in when its state or its time comes', async () => {
    const wrapper = await open({
      now: new Date('2026-12-15T23:00:00Z'),
      tiles: { ...TILES, readings: { ...TILES.readings, 'sensor.washing': reading('on') } },
    })

    expect(ids(wrapper)).toEqual(['tile-outside', 'tile-bins', 'tile-washing', 'tile-night'])
    expect(wrapper.get('[data-testid="tile-washing"] [data-testid="tile-value"]').text()).toBe('Running')
    // The door has not been read: a dash, drawn faint.
    expect(wrapper.get('[data-testid="tile-night"] [data-testid="tile-value"]').text()).toBe('–')
    expect(wrapper.get('[data-testid="tile-night"]').classes()).toContain('unknown')
  })

  it('says so when no tiles are set up, and draws nothing when none show', async () => {
    expect((await open({ tiles: undefined })).find('[data-testid="tiles-none"]').exists()).toBe(true)
    const quiet = await open({ tiles: { tiles: [TILES.tiles[2]!], readings: { 'sensor.washing': reading('off') } } })
    expect(quiet.find('[data-testid="tiles-none"]').exists()).toBe(false)
    expect(quiet.findAll('article')).toHaveLength(0)
  })
})

describe('the tiles pane of a custom layout', () => {
  it('draws the tiles at the pane\'s own size, unscaled', async () => {
    const layout: CustomLayout = {
      id: 'kitchen',
      name: 'Kitchen',
      landscape: { rows: [{ size: 3, panes: [{ component: 'agenda', size: 1 }] }, { size: 1, panes: [{ component: 'tiles', size: 1 }] }] },
      portrait: { rows: [{ size: 3, panes: [{ component: 'agenda', size: 1 }] }, { size: 1, panes: [{ component: 'tiles', size: 1 }] }] },
      options: {},
      photo_feed: null,
      created_at: '2026-10-01T09:00:00.000Z',
      updated_at: '2026-10-01T09:00:00.000Z',
    }
    const wrapper = await mountSuspended(CustomLayoutView, { props: props({ layout, stage: { width: 2560, height: 1440, orientation: 'landscape' } }) })
    mounted.push(wrapper)
    const pane = wrapper.get('[data-testid="layout-pane-tiles"]')

    expect(pane.attributes('style')).toContain('height: 360px')
    expect(pane.get('.virtual-stage').attributes('data-scale')).toBe('1')
    expect(pane.findAll('article').map(article => article.attributes('data-testid'))).toEqual(['tile-outside', 'tile-bins'])
  })
})
