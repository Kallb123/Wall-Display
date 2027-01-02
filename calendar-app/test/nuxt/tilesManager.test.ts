import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { parse } from 'yaml'
import { clearNuxtState } from '#imports'
import TilesManager from '~/components/tiles/TilesManager.vue'
import type { SavedTile, TileCheck, TilesResponse } from '../../shared/tiles'

// The tiles on the Layouts tab (issue 73) against a pretend server: `$fetch` answers as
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
  if (url === '/api/schemas/tile') return { type: 'object', title: 'tile' }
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
  // Form or code is one choice for every editor, kept in the browser.
  localStorage.clear()
  clearNuxtState('settings-editor-mode')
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

  it('makes a countdown, hiding the fields it does not use', async () => {
    response = { ...response, tiles: [] }
    const wrapper = await mountManager()
    await find(wrapper, 'new-tile').trigger('click')
    await find(wrapper, 'tile-entity').setValue('sensor.washer')
    await find(wrapper, 'tile-label').setValue('Washing')
    await find(wrapper, 'tile-countdown').trigger('click')
    expect(find(wrapper, 'tile-decimals').exists()).toBe(false)
    expect(find(wrapper, 'tile-add-state').exists()).toBe(false)
    await find(wrapper, 'tile-countdown-minutes').setValue('90')
    // The entity says "running", which is no time.
    await find(wrapper, 'tile-read').trigger('click')
    await flushPromises()
    expect(find(wrapper, 'tile-preview-hidden').text()).toBe('Hidden right now: there is no time left to count.')

    await find(wrapper, 'tile-editor').trigger('submit')
    await flushPromises()
    expect(writes().at(-1)?.body).toEqual({ label: 'Washing', entity_id: 'sensor.washer', countdown: { minutes: 90 }, conditions: [], displays: null })
  })

  it('adds a second line, read with the tile\'s own entity', async () => {
    response = { ...response, tiles: [] }
    const wrapper = await mountManager()
    await find(wrapper, 'new-tile').trigger('click')
    await find(wrapper, 'tile-entity').setValue('media_player.kitchen')
    await find(wrapper, 'tile-label').setValue('Kitchen')
    await find(wrapper, 'tile-detail-attribute').setValue('media artist')
    await find(wrapper, 'tile-editor').trigger('submit')
    expect(find(wrapper, 'tile-detail-error').text()).toContain('Second line must be an attribute name')

    await find(wrapper, 'tile-detail-attribute').setValue('')
    await find(wrapper, 'tile-detail-entity').setValue('sensor.washer')
    await find(wrapper, 'tile-read').trigger('click')
    await flushPromises()
    expect(find(wrapper, 'tile-detail').text()).toBe('running')

    await find(wrapper, 'tile-editor').trigger('submit')
    await flushPromises()
    expect(writes().at(-1)?.body).toEqual({ label: 'Kitchen', entity_id: 'media_player.kitchen', detail: { entity_id: 'sensor.washer' }, conditions: [], displays: null })
  })

  it('styles each part of the text, in the preview too', async () => {
    response = { ...response, tiles: [] }
    const wrapper = await mountManager()
    await find(wrapper, 'new-tile').trigger('click')
    await find(wrapper, 'tile-entity').setValue('sensor.washer')
    await find(wrapper, 'tile-label').setValue('Washer')
    await find(wrapper, 'tile-text-label-size').setValue('xs')
    await find(wrapper, 'tile-text-value-weight').setValue('bold')
    await find(wrapper, 'tile-text-unit-dimmed').trigger('click')
    expect(wrapper.find('[data-testid="tile-editor-preview"] .value').classes()).toContain('bold')

    await find(wrapper, 'tile-editor').trigger('submit')
    await flushPromises()
    expect(writes().at(-1)?.body).toEqual({ label: 'Washer', entity_id: 'sensor.washer', text_styles: { label: { size: 'xs' }, value: { weight: 'bold' }, unit: { dimmed: true } }, conditions: [], displays: null })
  })

  it('adds an underline that follows another entity, and reads it for the preview', async () => {
    response = { ...response, tiles: [] }
    const wrapper = await mountManager()
    await find(wrapper, 'new-tile').trigger('click')
    await find(wrapper, 'tile-entity').setValue('sensor.solar_energy')
    await find(wrapper, 'tile-label').setValue('Solar')
    await find(wrapper, 'tile-underline-switch').trigger('click')
    await find(wrapper, 'tile-underline-entity').setValue('sensor.washer')
    await find(wrapper, 'tile-editor').trigger('submit')
    expect(find(wrapper, 'tile-underline-error').text()).toBe('Maximum must be a number')

    await find(wrapper, 'tile-underline-max').setValue('4000')
    await find(wrapper, 'tile-underline-read').trigger('click')
    await flushPromises()
    expect(find(wrapper, 'tile-underline-read-result').text()).toContain('Washing machine')
    // Its name is not the tile's, and "running" fills no bar.
    expect((find(wrapper, 'tile-label').element as HTMLInputElement).value).toBe('Solar')
    expect(find(wrapper, 'tile-underline').exists()).toBe(false)

    await find(wrapper, 'tile-editor').trigger('submit')
    await flushPromises()
    expect(writes().at(-1)?.body).toEqual({ label: 'Solar', entity_id: 'sensor.solar_energy', underline: { entity_id: 'sensor.washer', min: 0, max: 4000 }, conditions: [], displays: null })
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

describe('the code view (issue 202)', () => {
  const code = (wrapper: Wrapper) => find(wrapper, 'code-text').element as HTMLTextAreaElement
  const previewLabel = (wrapper: Wrapper) => find(wrapper, 'tile-editor-preview').find('.label').text()

  async function openInCode() {
    const wrapper = await mountManager()
    await find(wrapper, 'tile-edit').trigger('click')
    await find(wrapper, 'editor-mode-code').trigger('click')
    await flushPromises()
    return wrapper
  }

  it('shows the tile as the YAML the form would send, and saves what is typed', async () => {
    const wrapper = await openInCode()
    expect(find(wrapper, 'tile-label').exists()).toBe(false)
    expect(parse(code(wrapper).value)).toEqual({ label: 'Outside', entity_id: 'sensor.outside', icon: 'thermometer', colour: '#3F7FBF', decimals: 1, conditions: [{ type: 'numeric', below: 5 }], displays: null })
    expect(find(wrapper, 'code-ok').exists()).toBe(true)

    await find(wrapper, 'code-text').setValue('label: Garden\nentity_id: sensor.outside\nicon: 🌡️\nunit: °\ndisplays: [kitchen]\n')
    // The preview follows what is typed.
    expect(previewLabel(wrapper)).toBe('Garden')

    await find(wrapper, 'tile-editor').trigger('submit')
    await flushPromises()
    expect(writes()).toEqual([{
      method: 'PUT',
      url: '/api/tiles/outside',
      body: { label: 'Garden', entity_id: 'sensor.outside', icon: '🌡️', unit: '°', conditions: [], displays: ['kitchen'] },
    }])
  })

  it('says what is wrong and on which line, keeps the last tile that passed, and saves nothing', async () => {
    const wrapper = await openInCode()

    await find(wrapper, 'code-text').setValue('label: Garden\nentity_id: Sensor Outside\n')
    expect(find(wrapper, 'code-problems').text()).toContain('Line 2: entity_id: must be an entity id')
    expect(code(wrapper).getAttribute('aria-invalid')).toBe('true')
    expect(previewLabel(wrapper)).toBe('Outside')

    await find(wrapper, 'code-text').setValue('label: [Garden\n')
    expect(find(wrapper, 'code-problems').text()).toMatch(/Line \d/)

    await find(wrapper, 'tile-editor').trigger('submit')
    await flushPromises()
    expect(writes()).toEqual([])

    // Back in the form, the tile is as it last passed.
    await find(wrapper, 'editor-mode-form').trigger('click')
    expect((find(wrapper, 'tile-label').element as HTMLInputElement).value).toBe('Outside')
  })

  it('carries a change made in the form into the code, and back, and keeps the choice for the next editor', async () => {
    const wrapper = await mountManager()
    await find(wrapper, 'tile-edit').trigger('click')
    await find(wrapper, 'tile-label').setValue('Patio')
    await find(wrapper, 'editor-mode-code').trigger('click')
    expect(parse(code(wrapper).value).label).toBe('Patio')

    await find(wrapper, 'code-text').setValue(code(wrapper).value.replace('label: Patio', 'label: Porch'))
    await find(wrapper, 'editor-mode-form').trigger('click')
    expect((find(wrapper, 'tile-label').element as HTMLInputElement).value).toBe('Porch')

    await find(wrapper, 'editor-mode-code').trigger('click')
    expect(JSON.parse(localStorage.getItem('wallcal.settings.editor')!)).toEqual({ mode: 'code', format: 'yaml' })
    await find(wrapper, 'tile-cancel').trigger('click')
    await find(wrapper, 'new-tile').trigger('click')
    expect(find(wrapper, 'code-view').exists()).toBe(true)
  })

  it('writes JSON when asked, and reads either', async () => {
    const wrapper = await openInCode()
    await find(wrapper, 'code-format-json').trigger('click')
    expect(JSON.parse(code(wrapper).value)).toMatchObject({ label: 'Outside' })

    await find(wrapper, 'code-text').setValue('label: Yard\nentity_id: sensor.outside\n')
    expect(previewLabel(wrapper)).toBe('Yard')
  })

  it('pastes an answer from a chat, code fence and all, and copies a prompt with the schema', async () => {
    const clipboard = { readText: vi.fn(), writeText: vi.fn().mockResolvedValue(undefined) }
    vi.stubGlobal('navigator', { ...navigator, clipboard })
    try {
      const wrapper = await openInCode()

      await find(wrapper, 'code-copy-ai').trigger('click')
      await flushPromises()
      const prompt = clipboard.writeText.mock.calls[0]![0] as string
      expect(prompt).toContain('label: Outside')
      expect(prompt).toContain('"title": "tile"')

      clipboard.readText.mockResolvedValue('Here it is:\n\n```yaml\nlabel: Shed\nentity_id: sensor.shed\n```\n')
      await find(wrapper, 'code-paste').trigger('click')
      await flushPromises()
      expect(code(wrapper).value).toBe('label: Shed\nentity_id: sensor.shed\n')
      expect(previewLabel(wrapper)).toBe('Shed')
      expect(find(wrapper, 'code-status').text()).toBe('Pasted.')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
