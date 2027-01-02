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
    tile({ id: 'bins', label: 'Bins', entity_id: 'sensor.bins', icon: '🗑️' }),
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
  it('counts a countdown down with the wall\'s clock, and drops it at the end', async () => {
    const wall: WallTiles = {
      tiles: [tile({ id: 'washing', label: 'Washing', entity_id: 'timer.washing', countdown: {} })],
      readings: { 'timer.washing': reading('active', { attributes: { finishes_at: '2026-12-15T12:42:00+00:00' } }) },
    }
    const wrapper = await open({ tiles: wall })
    expect(wrapper.get('[data-testid="tile-value"]').text()).toBe('42 min')
    await wrapper.setProps({ now: new Date('2026-12-15T12:41:30Z') })
    expect(wrapper.get('[data-testid="tile-value"]').text()).toBe('1 min')
    await wrapper.setProps({ now: new Date('2026-12-15T12:42:00Z') })
    expect(ids(wrapper)).toEqual([])
  })

  it('shows a speaker\'s song over its artist only while it plays', async () => {
    const tiles = [tile({ id: 'song', label: 'Kitchen', entity_id: 'media_player.kitchen', attribute: 'media_title', detail: { attribute: 'media_artist' }, conditions: [{ type: 'state', is: ['playing'] }] })]
    const wall = (state: string, attributes: EntityReading['attributes']): WallTiles => ({ tiles, readings: { 'media_player.kitchen': reading(state, { attributes }) } })
    const wrapper = await open({ tiles: wall('playing', { media_title: 'Here Comes the Sun', media_artist: 'The Beatles' }) })
    expect(wrapper.get('[data-testid="tile-value"]').text()).toBe('Here Comes the Sun')
    expect(wrapper.get('[data-testid="tile-detail"]').text()).toBe('The Beatles')
    await wrapper.setProps({ tiles: wall('playing', { media_title: 'The news' }) })
    expect(wrapper.find('[data-testid="tile-detail"]').exists()).toBe(false)
    await wrapper.setProps({ tiles: wall('off', {}) })
    expect(ids(wrapper)).toEqual([])
  })

  it('draws each part of the text in its own size, weight and strength', async () => {
    const tiles = [tile({ id: 'a', label: 'Solar', entity_id: 'sensor.a', detail: { attribute: 'b' }, text_styles: { label: { size: 's', weight: 'regular' }, value: { size: 'xl', weight: 'bold' }, unit: { dimmed: true } } })]
    const wrapper = await open({ tiles: { tiles, readings: { 'sensor.a': reading('12', { unit: 'kWh', attributes: { b: 'more' } }) } } })
    const style = wrapper.get('article').attributes('style')
    expect(style).toContain('--label-scale: 0.8')
    expect(style).toContain('--value-scale: 1.5')
    expect(style).not.toContain('--detail-scale')
    expect(wrapper.get('.label').classes()).toContain('regular')
    expect(wrapper.get('.value').classes()).toContain('bold')
    expect(wrapper.get('.unit').classes()).toEqual(['unit', 'dimmed'])
    expect(wrapper.get('.detail').classes()).toEqual(['detail'])
  })

  it('fills a tile\'s underline from its other entity, and draws none without a number', async () => {
    const tiles = [tile({ id: 'solar', label: 'Solar', entity_id: 'sensor.solar_energy', underline: { entity_id: 'sensor.solar_power', min: 0, max: 4000 } })]
    const wall = (power: string): WallTiles => ({ tiles, readings: { 'sensor.solar_energy': reading('12.4', { unit: 'kWh' }), 'sensor.solar_power': reading(power) } })
    const wrapper = await open({ tiles: wall('1500') })
    expect(wrapper.get('[data-testid="tile-value"]').text()).toBe('12.4kWh')
    expect(wrapper.get('[data-testid="tile-underline"] .fill').attributes('style')).toContain('width: 37.5%')
    await wrapper.setProps({ tiles: wall('unavailable') })
    expect(wrapper.find('[data-testid="tile-underline"]').exists()).toBe(false)
  })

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

  it('centres the tiles, or keeps them to the side of the pane it is told', async () => {
    expect((await open()).classes()).toEqual(expect.arrayContaining(['x-center', 'y-center']))
    expect((await open({ anchor: { x: 'right', y: 'top' } })).classes()).toEqual(expect.arrayContaining(['x-right', 'y-top']))
  })

  it('tints the tile with its colour, and draws it plain when the layout sets nothing', async () => {
    const wrapper = await open()

    expect(wrapper.get('[data-testid="tile-outside"]').attributes('style')).toContain('--tint: #6F9CCB')
    for (const id of ['outside', 'bins']) {
      const card = wrapper.get(`[data-testid="tile-${id}"]`)
      expect(card.attributes('style') ?? '').not.toMatch(/zoom|--card-alpha|--content-alpha/)
      expect(card.classes()).not.toContain('see-through')
      expect(card.classes()).not.toContain('glass')
    }
    expect(wrapper.get('.tiles').attributes('style') ?? '').not.toContain('opacity')
  })

  it('draws the tiles at the layout\'s size and each tile\'s own, with the opacities it sets', async () => {
    const wrapper = await open({
      paneOptions: {
        ...DEFAULT_PANE_OPTIONS,
        tile_size: 's',
        foreground_opacity: 80,
        tile_styles: { bins: { size: 'xl', background_opacity: 0, foreground_opacity: 50 } },
      },
    })

    const outside = wrapper.get('[data-testid="tile-outside"]')
    expect(outside.attributes('style')).toContain('zoom: 0.8')
    expect(outside.classes()).not.toContain('see-through')
    const bins = wrapper.get('[data-testid="tile-bins"]')
    expect(bins.attributes('style')).toContain('zoom: 1.5')
    expect(bins.attributes('style')).toContain('--card-alpha: 0%')
    expect(bins.attributes('style')).toContain('--content-alpha: 0.5')
    expect(bins.classes()).toContain('see-through')
    // Everything on the pane fades together.
    expect(wrapper.get('.tiles').attributes('style')).toContain('opacity: 0.8')
  })

  it('draws every card on glass when the layout says so', async () => {
    const wrapper = await open({ paneOptions: { ...DEFAULT_PANE_OPTIONS, card_style: 'glass' } })

    for (const id of ['outside', 'bins']) expect(wrapper.get(`[data-testid="tile-${id}"]`).classes()).toContain('glass')
  })

  it('fades each glass card by the pane\'s foreground rather than the whole list, so the glass still blurs', async () => {
    const wrapper = await open({ paneOptions: { ...DEFAULT_PANE_OPTIONS, card_style: 'glass', foreground_opacity: 80, tile_styles: { bins: { background_opacity: 50 } } } })

    expect(wrapper.get('.tiles').attributes('style') ?? '').not.toContain('opacity')
    const outside = wrapper.get('[data-testid="tile-outside"]').attributes('style')
    expect(outside).toContain('--card-alpha: 80%')
    expect(outside).toContain('--content-alpha: 0.8')
    expect(wrapper.get('[data-testid="tile-bins"]').attributes('style')).toContain('--card-alpha: 40%')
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
    // On the rows it has no ground of its own to fade.
    expect(pane.classes()).not.toContain('see-through')
  })

  it('fades the ground of a Tiles pane floating on a layer, as its layout sets', async () => {
    const arrangement = { rows: [{ size: 1, panes: [{ component: 'agenda' as const, size: 1 }] }], layers: [{ tiles: [{ component: 'tiles' as const, x: 0, y: 4, width: 6, height: 2 }] }] }
    const layout = (background_opacity: number): CustomLayout => ({
      id: 'kitchen',
      name: 'Kitchen',
      landscape: arrangement,
      portrait: arrangement,
      options: { tiles: { background_opacity } },
      photo_feed: null,
      created_at: '2026-10-01T09:00:00.000Z',
      updated_at: '2026-10-01T09:00:00.000Z',
    })
    const faded = await mountSuspended(CustomLayoutView, { props: props({ layout: layout(25), stage: { width: 2560, height: 1440, orientation: 'landscape' } }) })
    mounted.push(faded)
    const pane = faded.get('[data-testid="layout-pane-tiles"]')
    expect(pane.classes()).toEqual(expect.arrayContaining(['tile', 'see-through']))
    expect(pane.attributes('style')).toContain('--ground-alpha: 0.25')

    const opaque = await mountSuspended(CustomLayoutView, { props: props({ layout: layout(100), stage: { width: 2560, height: 1440, orientation: 'landscape' } }) })
    mounted.push(opaque)
    expect(opaque.get('[data-testid="layout-pane-tiles"]').classes()).not.toContain('see-through')
  })
})
