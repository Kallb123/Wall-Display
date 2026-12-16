import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import TilesManager from '~/components/tiles/TilesManager.vue'
import type { SavedTile, TileCheck, TilesResponse } from '../../shared/tiles'

// The Tiles tab (issue 73) against a pretend server: `$fetch` answers as
// /api/tiles does and every request is recorded.

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }))
mockNuxtImport('$fetch', () => fetchMock)

const STAMP = '2026-12-01T10:00:00.000Z'
const tile = (changes: Partial<SavedTile> = {}): SavedTile => ({
  id: 'outside',
  label: 'Outside',
  entity_id: 'sensor.outside',
  icon: 'thermometer',
  colour: '#3F7FBF',
  decimals: 1,
  conditions: [{ type: 'numeric', below: 5 }],
  displays: null,
  created_at: STAMP,
  updated_at: STAMP,
  ...changes,
})

const CHECK: TileCheck = { entity_id: 'sensor.washer', name: 'Washing machine', reading: { state: 'running', unit: null, attributes: {}, stale: false }, attributes: ['remaining'] }

let response: TilesResponse
let requests: { method: string, url: string, body?: unknown }[]
let failure: { code: number, message: string } | null

function refusal(code: number, message: string) {
  return Object.assign(new Error(`${code}`), { statusCode: code, data: { statusCode: code, message } })
}

async function server(url: string, options: { method?: string, body?: unknown } = {}) {
  const method = options.method ?? 'GET'
  requests.push({ method, url, body: options.body })
  if (url === '/api/remote') return { pin_required: false }
  if (method === 'GET') return structuredClone(response)
  if (failure) throw refusal(failure.code, failure.message)
  if (url === '/api/tiles/check') return CHECK
  if (method === 'DELETE') return undefined
  if (method === 'PUT' && url === '/api/tiles') {
    const ids = (options.body as { ids: string[] }).ids
    return ids.map(id => response.tiles.find(saved => saved.id === id)!)
  }
  return { ...tile(), ...(options.body as object) }
}

const mounted: { unmount: () => void }[] = []

async function mountManager() {
  const wrapper = await mountSuspended(TilesManager)
  mounted.push(wrapper)
  await flushPromises()
  return wrapper
}

type Wrapper = Awaited<ReturnType<typeof mountManager>>
const find = (wrapper: Wrapper, testid: string) => wrapper.find(`[data-testid="${testid}"]`)
const writes = () => requests.filter(request => request.method !== 'GET' && request.url !== '/api/remote')

beforeEach(() => {
  fetchMock.mockImplementation(server)
  response = {
    tiles: [tile(), tile({ id: 'bins', label: 'Bins', entity_id: 'sensor.bins', icon: '🗑️', colour: undefined, decimals: undefined, displays: ['hallway'], conditions: [{ type: 'time', after: '18:00', weekdays: ['sun', 'wed'] }] })],
    readings: { 'sensor.outside': { state: '3.62', unit: '°C', attributes: {}, stale: false } },
    chosen_by: { bins: ['Kitchen'] },
    homeassistant: true,
    displays: [{ id: 'hallway', name: 'Hallway' }, { id: 'kitchen', name: 'Kitchen' }],
  }
  requests = []
  failure = null
})

afterEach(() => {
  mounted.splice(0).forEach(wrapper => wrapper.unmount())
  fetchMock.mockReset()
})

describe('the tiles list', () => {
  it('shows each tile in order, with its preview, what it reads, when and where it shows', async () => {
    const wrapper = await mountManager()

    const cards = wrapper.findAll('[data-testid="tile-card"]')
    expect(cards.map(card => card.find('[data-testid="tile-card-label"]').text())).toEqual(['Outside', 'Bins'])
    expect(cards[0]!.find('[data-testid="tile-value"]').text()).toBe('3.6°C')
    expect(cards[0]!.find('[data-testid="tile-card-summary"]').text()).toContain('Every display')
    expect(cards[0]!.find('[data-testid="tile-card-conditions"]').text()).toBe('Below 5')
    expect(cards[1]!.find('[data-testid="tile-value"]').text()).toBe('–')
    expect(cards[1]!.find('[data-testid="tile-card-summary"]').text()).toContain('Hallway')
    expect(cards[1]!.find('[data-testid="tile-card-conditions"]').text()).toBe('18:00–24:00 on Sun, Wed')
    expect(cards[0]!.find('[data-testid="tile-card-chosen"]').exists()).toBe(false)
    expect(cards[1]!.find('[data-testid="tile-card-chosen"]').text()).toBe('Picked by layout Kitchen')
    expect(find(wrapper, 'tiles-no-ha').exists()).toBe(false)
  })

  it('has an empty state, and says when Home Assistant is not set up', async () => {
    response = { ...response, tiles: [], readings: {}, chosen_by: {}, homeassistant: false }
    const wrapper = await mountManager()

    expect(find(wrapper, 'tiles-empty').exists()).toBe(true)
    expect(find(wrapper, 'tiles-no-ha').text()).toContain('Home Assistant isn\'t set up')
  })

  it('moves a tile down with the whole new order', async () => {
    const wrapper = await mountManager()

    expect(find(wrapper, 'tile-up').attributes('disabled')).toBeDefined()
    await find(wrapper, 'tile-down').trigger('click')
    await flushPromises()

    expect(writes()).toEqual([{ method: 'PUT', url: '/api/tiles', body: { ids: ['bins', 'outside'] } }])
  })

  it('deletes after asking', async () => {
    const wrapper = await mountManager()

    await find(wrapper, 'tile-delete').trigger('click')
    expect(writes()).toHaveLength(0)
    await find(wrapper, 'confirm-ok').trigger('click')
    await flushPromises()

    expect(writes()).toEqual([{ method: 'DELETE', url: '/api/tiles/outside', body: undefined }])
    expect(find(wrapper, 'tiles-note').text()).toBe('Deleted Outside.')
  })
})

describe('the editor', () => {
  it('makes a tile with every kind of setting', async () => {
    response = { ...response, tiles: [] }
    const wrapper = await mountManager()

    await find(wrapper, 'new-tile').trigger('click')
    await find(wrapper, 'tile-entity').setValue('sensor.washer')
    await find(wrapper, 'tile-read').trigger('click')
    await flushPromises()
    // The label is filled from Home Assistant's name, and the preview has the value.
    expect((find(wrapper, 'tile-label').element as HTMLInputElement).value).toBe('Washing machine')
    expect(find(wrapper, 'tile-editor-preview').find('[data-testid="tile-value"]').text()).toBe('running')

    await find(wrapper, 'tile-label').setValue('Washing')
    await find(wrapper, 'tile-icon-washing-machine').setValue(true)
    await find(wrapper, 'tile-tinted').trigger('click')
    await find(wrapper, 'tile-add-state').trigger('click')
    await find(wrapper, 'tile-state-from').setValue('running')
    await find(wrapper, 'tile-state-to').setValue('Running')
    expect(find(wrapper, 'tile-editor-preview').find('[data-testid="tile-value"]').text()).toBe('Running')

    await find(wrapper, 'condition-add').trigger('click')
    await find(wrapper, 'condition-not').setValue('idle, off')
    await find(wrapper, 'condition-add-type').setValue('time')
    await find(wrapper, 'condition-add').trigger('click')
    await find(wrapper, 'condition-after').setValue('07:00')
    await find(wrapper, 'condition-before').setValue('22:00')
    await find(wrapper, 'condition-day-sat').setValue(true)
    await find(wrapper, 'condition-day-mon').setValue(true)
    await find(wrapper, 'tile-all-displays').trigger('click')
    await find(wrapper, 'tile-display-kitchen').setValue(true)
    await find(wrapper, 'tile-editor').trigger('submit')
    await flushPromises()

    expect(writes()).toEqual([
      { method: 'POST', url: '/api/tiles/check', body: { entity_id: 'sensor.washer' } },
      {
        method: 'POST',
        url: '/api/tiles',
        body: {
          label: 'Washing',
          entity_id: 'sensor.washer',
          icon: 'washing-machine',
          colour: '#C67139',
          states: { running: 'Running' },
          conditions: [{ type: 'state', not: ['idle', 'off'] }, { type: 'time', after: '07:00', before: '22:00', weekdays: ['mon', 'sat'] }],
          displays: ['kitchen'],
        },
      },
    ])
    expect(find(wrapper, 'tile-editor').exists()).toBe(false)
    expect(find(wrapper, 'tiles-note').text()).toBe('Added Washing.')
    // A tile has no size of its own: the layout sizes its tiles.
    expect(find(wrapper, 'tile-size').exists()).toBe(false)
  })

  it('changes a saved tile with a PUT to its id, keeping what it does not touch', async () => {
    const wrapper = await mountManager()

    await find(wrapper, 'tile-edit').trigger('click')
    expect(find(wrapper, 'tile-id').text()).toContain('outside')
    await find(wrapper, 'tile-own-unit').trigger('click')
    await find(wrapper, 'tile-unit').setValue('°')
    await find(wrapper, 'tile-emoji').setValue('🌡️')
    await find(wrapper, 'tile-editor').trigger('submit')
    await flushPromises()

    expect(writes()).toEqual([{
      method: 'PUT',
      url: '/api/tiles/outside',
      body: { label: 'Outside', entity_id: 'sensor.outside', icon: '🌡️', colour: '#3F7FBF', decimals: 1, unit: '°', conditions: [{ type: 'numeric', below: 5 }], displays: null },
    }])
  })

  it('shows what is wrong without sending anything', async () => {
    response = { ...response, tiles: [] }
    const wrapper = await mountManager()

    await find(wrapper, 'new-tile').trigger('click')
    await find(wrapper, 'condition-add-type').setValue('numeric')
    await find(wrapper, 'condition-add').trigger('click')
    await find(wrapper, 'condition-above').setValue('10')
    await find(wrapper, 'condition-below').setValue('5')
    await find(wrapper, 'tile-all-displays').trigger('click')
    await find(wrapper, 'tile-editor').trigger('submit')

    expect(find(wrapper, 'tile-label-error').text()).toBe('Label must not be empty')
    expect(find(wrapper, 'tile-entity-error').text()).toContain('must be an entity id')
    expect(wrapper.findAll('[data-testid="condition-error"]').map(error => error.text())).toEqual(['Above "above" must be less than "below"'])
    expect(find(wrapper, 'tile-displays-error').exists()).toBe(true)
    expect(writes()).toHaveLength(0)
  })

  it('shows the server\'s message when it refuses, and Home Assistant\'s when a read fails', async () => {
    const wrapper = await mountManager()
    await find(wrapper, 'tile-edit').trigger('click')

    failure = { code: 502, message: 'Home Assistant has no entity "sensor.outside" (HTTP 404)' }
    await find(wrapper, 'tile-read').trigger('click')
    await flushPromises()
    expect(find(wrapper, 'tile-read-error').text()).toBe('Home Assistant has no entity "sensor.outside" (HTTP 404)')

    failure = { code: 400, message: 'displays: unknown display "garage"' }
    await find(wrapper, 'tile-editor').trigger('submit')
    await flushPromises()
    expect(find(wrapper, 'tile-server-error').text()).toBe('Displays: unknown display "garage"')
    expect(find(wrapper, 'tile-editor').exists()).toBe(true)
  })

  it('says the preview is hidden when a condition does not hold now', async () => {
    response.readings = {}
    const wrapper = await mountManager()
    await find(wrapper, 'tile-edit').trigger('click')
    // A time condition that never holds today: a single minute long, and not now.
    await find(wrapper, 'condition-add-type').setValue('time')
    await find(wrapper, 'condition-add').trigger('click')
    const now = new Date()
    const hour = String((now.getHours() + 12) % 24).padStart(2, '0')
    await find(wrapper, 'condition-after').setValue(`${hour}:00`)
    await find(wrapper, 'condition-before').setValue(`${hour}:01`)

    expect(find(wrapper, 'tile-preview-hidden').text()).toBe('Hidden right now: condition 2 doesn\'t hold.')
  })
})
