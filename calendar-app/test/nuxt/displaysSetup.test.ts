import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import DisplaysPage from '~/pages/settings/displays.vue'
import { displayStateSchema } from '../../shared/display'
import type { DisplayBody, DisplayCreate, DisplayPreferences, DisplaySetupStatus } from '../../shared/settings'

// The Displays tab's Setup panels and "Add display" (issue 207) against a
// pretend server that answers GET /api/settings/display-settings and the
// writes as the real routes do (shared/settings.ts): a 400 carries
// `{ fields, problems }` in `data.data`.

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }))
mockNuxtImport('$fetch', () => fetchMock)

const prefs: DisplayPreferences = {
  theme: 'light',
  highlight_font: 'caprasimo',
  style: 'soft', styles: {},
  week_start: 'monday',
  month_return_minutes: 5,
  week_hours: { from: 7, to: 21 },
  day_parts: { afternoon: 12, evening: 17 },
  weather_on_dates: { month: true, week: true, week_parts: true, agenda: true },
  weather_animations: {}, wind_above: null, wind_unit: null,
  show_locations: true,
  burn_in: true,
  motion: 'off',
  takeover_art: 'behind',
  night_text: 'none',
  orientation: 'auto',
  schedule: null,
  resume_after_minutes: 30,
}

let status: DisplaySetupStatus
let requests: { method: string, url: string, body: unknown }[]
/** What the next write answers with instead of applying it. */
let refuse: ((method: string, url: string) => unknown) | null

function failure(code: number, message: string, data?: unknown) {
  return Object.assign(new Error(`${code}`), { statusCode: code, data: { statusCode: code, message, data } })
}

const refused = (fields: Record<string, string>, problems: string[] = []) => failure(400, 'Not saved', { fields, problems })

const card = (id: string, name: string) => ({
  id, name, theme: 'light', style: 'soft',
  styles: { month: 'soft', week: 'soft', week_parts: 'soft', agenda: 'soft', days: 'soft', today: 'soft', stars: 'soft' },
  state: displayStateSchema.parse({}), sockets: { display: 1, remote: 0 }, mqtt: 'connected', mqtt_error: null, monitor: null, pi_screen_backend: null,
})

function server(url: string, options: { method?: string, body?: unknown } = {}) {
  const method = options.method ?? 'GET'
  requests.push({ method, url, body: options.body })
  if (method === 'GET') {
    if (url === '/api/settings/displays') return status.displays.map(display => card(display.id, display.name))
    if (url === '/api/settings/display-settings') return structuredClone(status)
    if (url === '/api/settings/preferences') {
      return { displays: status.displays.map(display => ({ id: display.id, name: display.name, values: prefs })), shared: { values: {} }, photos_configured: true, alarm_configured: false, mqtt_configured: false }
    }
    if (url === '/api/settings/connections') return { mqtt: { configured: false, broker: null, discovery: false, connected: 0, total: 0 }, homeassistant: { configured: status.homeassistant, state: 'unconfigured', error: null, checked_at: null } }
    if (url === '/api/schedules') return []
    throw failure(404, `Not found: ${url}`)
  }
  const stop = refuse?.(method, url)
  if (stop) throw stop
  const match = /^\/api\/settings\/displays\/(.+)$/.exec(url)
  if (url === '/api/settings/displays' && method === 'POST') {
    const body = options.body as DisplayCreate
    status.displays.push({ id: body.id, name: body.name, initial_state: body.initial_state ?? null, monitor: body.monitor ?? null })
  } else if (match && method === 'PUT') {
    const entry = status.displays.find(candidate => candidate.id === match[1])
    if (!entry) throw failure(404, 'Unknown display')
    const body = options.body as DisplayBody
    Object.assign(entry, { name: body.name, initial_state: body.initial_state ?? null, monitor: body.monitor ?? null })
  } else if (match && method === 'DELETE') {
    status.displays = status.displays.filter(candidate => candidate.id !== match[1])
  } else {
    throw failure(404, `Not found: ${url}`)
  }
  return structuredClone(status)
}

const mounted: { unmount: () => void }[] = []

async function open() {
  const wrapper = await mountSuspended(DisplaysPage, { route: '/settings/displays' })
  mounted.push(wrapper)
  await flushPromises()
  return wrapper
}

type Wrapper = Awaited<ReturnType<typeof open>>
const writes = () => requests.filter(request => request.method !== 'GET')
const find = (wrapper: Wrapper, testid: string) => wrapper.find(`[data-testid="${testid}"]`)
const hallway = (wrapper: Wrapper) => wrapper.find('[data-display="hallway"]')

async function editHallway(wrapper: Wrapper) {
  await hallway(wrapper).find('[data-testid="setup-edit"]').trigger('click')
}

beforeEach(() => {
  fetchMock.mockImplementation(async (url: string, options?: object) => server(url, options))
  status = {
    displays: [
      { id: 'hallway', name: 'Hallway', initial_state: { view: 'week' }, monitor: null },
      { id: 'kitchen', name: 'Kitchen', initial_state: null, monitor: null },
    ],
    homeassistant: true,
    photos: true,
    photo_sources: ['immich', 'shared'],
  }
  requests = []
  refuse = null
  localStorage.clear()
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  vi.restoreAllMocks()
})

describe('the Setup panel', () => {
  it('shows a summary after Look and Schedule and timing, and no form until Edit is pressed', async () => {
    const wrapper = await open()
    const panel = hallway(wrapper).find('[data-testid="display-setup"]')
    expect(panel.find('[data-testid="setup-summary"]').text()).toBe('Starts on Week. No monitor.')
    expect(hallway(wrapper).find('[data-testid="setup-form"]').exists()).toBe(false)
    const html = hallway(wrapper).html()
    const at = ['display-look', 'display-timing', 'display-setup'].map(id => html.indexOf(`data-testid="${id}"`))
    expect(at).not.toContain(-1)
    expect(at).toEqual([...at].sort((a, b) => a - b))
  })

  it('saves a new name, initial state and monitor, then shows the new summary', async () => {
    const wrapper = await open()
    await editHallway(wrapper)
    await find(wrapper, 'setup-name').setValue('Hall')
    await hallway(wrapper).find('[data-testid="setup-view"]').setValue('default')
    await hallway(wrapper).find('[data-testid="setup-presence"]').setValue('off')
    await hallway(wrapper).find('[data-testid="setup-monitor"]').trigger('click')
    await hallway(wrapper).find('[data-testid="setup-entity"]').setValue('media_player.hall')
    await hallway(wrapper).find('[data-testid="setup-wall-source"]').setValue('HDMI 1')
    await hallway(wrapper).find('[data-testid="display-setup"] [data-testid="save"]').trigger('click')
    await flushPromises()

    expect(writes()).toEqual([{
      method: 'PUT',
      url: '/api/settings/displays/hallway',
      body: { name: 'Hall', initial_state: { auto_presence: false }, monitor: { entity_id: 'media_player.hall', wall_source: 'HDMI 1', power: false, track_input: true } },
    }])
    expect(hallway(wrapper).find('[data-testid="setup-outcome"]').text()).toContain('Saved')
    expect(hallway(wrapper).find('[data-testid="setup-summary"]').text()).toBe('Auto presence off. Monitor media_player.hall.')
  })

  it('does not send a blank name, or a monitor without its fields', async () => {
    const wrapper = await open()
    await editHallway(wrapper)
    await find(wrapper, 'setup-name').setValue(' ')
    await hallway(wrapper).find('[data-testid="setup-monitor"]').trigger('click')
    await hallway(wrapper).find('[data-testid="display-setup"] [data-testid="save"]').trigger('click')
    await flushPromises()

    expect(writes()).toEqual([])
    const errors = hallway(wrapper).findAll('[data-testid="field-error"]').map(error => error.text())
    expect(errors.some(text => text.startsWith('Name'))).toBe(true)
    expect(errors.some(text => text.startsWith('Entity'))).toBe(true)
    expect(errors.some(text => text.startsWith('Wall source'))).toBe(true)
  })

  it('shows what the server refused beside the field', async () => {
    refuse = () => refused({ 'initial_state.photo_source': 'is not set up', 'monitor.entity_id': 'is not a media player' })
    const wrapper = await open()
    await editHallway(wrapper)
    await hallway(wrapper).find('[data-testid="setup-source"]').setValue('immich')
    await hallway(wrapper).find('[data-testid="display-setup"] [data-testid="save"]').trigger('click')
    await flushPromises()

    const errors = hallway(wrapper).findAll('[data-testid="field-error"]').map(error => error.text())
    expect(errors).toContain('Photo source is not set up')
    expect(hallway(wrapper).find('[data-testid="setup-outcome"]').text()).toBe('Not saved')
    expect(find(wrapper, 'unsaved').exists()).toBe(true)
  })

  it('puts the saved values back on Discard', async () => {
    const wrapper = await open()
    await editHallway(wrapper)
    await find(wrapper, 'setup-name').setValue('Other')
    await hallway(wrapper).find('[data-testid="discard"]').trigger('click')
    expect((find(wrapper, 'setup-name').element as HTMLInputElement).value).toBe('Hallway')
  })

  it('offers only the photo sources on offer, and keeps a saved one that is not', async () => {
    status.displays[0]!.initial_state = { photo_source: 'google' }
    const wrapper = await open()
    await editHallway(wrapper)
    const labels = hallway(wrapper).findAll('[data-testid="setup-source"] option').map(option => option.text())
    expect(labels).toEqual(['Usual default', 'Immich', 'Shared', 'Google Photos (not set up)'])
  })

  it('leaves out the photo views when there are no photos', async () => {
    status.photos = false
    const wrapper = await open()
    await editHallway(wrapper)
    const values = hallway(wrapper).findAll('[data-testid="setup-view"] option').map(option => option.element.getAttribute('value'))
    expect(values).not.toContain('photo')
    expect(values).toContain('month')
  })

  it('has no monitor fields without Home Assistant, only a note', async () => {
    status.homeassistant = false
    const wrapper = await open()
    await editHallway(wrapper)
    expect(find(wrapper, 'setup-monitor').exists()).toBe(false)
    expect(find(wrapper, 'setup-entity').exists()).toBe(false)
    expect(find(wrapper, 'setup-monitor-note').text()).toContain('needs Home Assistant')
  })
})

describe('adding a display', () => {
  async function startAdd(wrapper: Wrapper) {
    await find(wrapper, 'display-add-open').trigger('click')
  }

  it('makes the id from the name until it is typed in, then adds at the end and reads the preferences again', async () => {
    const wrapper = await open()
    await startAdd(wrapper)
    const form = find(wrapper, 'display-add-form')
    await form.find('[data-testid="setup-name"]').setValue('Back Porch')
    expect((form.find('[data-testid="setup-id"]').element as HTMLInputElement).value).toBe('back-porch')
    await form.find('[data-testid="setup-copy"]').setValue('kitchen')
    await form.find('[data-testid="setup-view"]').setValue('agenda')
    const before = requests.filter(request => request.url === '/api/settings/preferences').length
    await form.trigger('submit')
    await flushPromises()

    expect(writes()).toEqual([{
      method: 'POST',
      url: '/api/settings/displays',
      body: { id: 'back-porch', name: 'Back Porch', initial_state: { view: 'agenda' }, monitor: null, copy_preferences_from: 'kitchen' },
    }])
    expect(find(wrapper, 'display-add-form').exists()).toBe(false)
    expect(find(wrapper, 'display-setup-note').text()).toContain('Added Back Porch')
    expect(requests.filter(request => request.url === '/api/settings/preferences').length).toBe(before + 1)
  })

  it('keeps an id that was typed', async () => {
    const wrapper = await open()
    await startAdd(wrapper)
    const form = find(wrapper, 'display-add-form')
    await form.find('[data-testid="setup-id"]').setValue('porch')
    await form.find('[data-testid="setup-name"]').setValue('Back Porch')
    expect((form.find('[data-testid="setup-id"]').element as HTMLInputElement).value).toBe('porch')
  })

  it('checks the name and the id before sending, and an id already used', async () => {
    const wrapper = await open()
    await startAdd(wrapper)
    const form = find(wrapper, 'display-add-form')
    await form.trigger('submit')
    expect(form.findAll('[data-testid="field-error"]').map(error => error.text())).toEqual(['Name is needed', 'Id is needed'])
    await form.find('[data-testid="setup-name"]').setValue('Kitchen')
    await flushPromises()
    expect(form.find('[data-testid="field-error"]').text()).toBe('Id is already used by another display')
    expect(writes()).toEqual([])
  })

  it('shows what the server refused by field, and stays open', async () => {
    refuse = () => refused({ id: 'is already used by another display', copy_preferences_from: 'is not a display' })
    const wrapper = await open()
    await startAdd(wrapper)
    const form = find(wrapper, 'display-add-form')
    await form.find('[data-testid="setup-name"]').setValue('Porch')
    await form.trigger('submit')
    await flushPromises()

    expect(form.findAll('[data-testid="field-error"]').map(error => error.text())).toEqual(['Id is already used by another display', 'is not a display'])
    expect(find(wrapper, 'display-add-form').exists()).toBe(true)
  })

  it('closes on Cancel without sending anything', async () => {
    const wrapper = await open()
    await startAdd(wrapper)
    await find(wrapper, 'display-add-cancel').trigger('click')
    expect(find(wrapper, 'display-add-form').exists()).toBe(false)
    expect(writes()).toEqual([])
  })

  it('is not offered when the setup could not be read', async () => {
    fetchMock.mockImplementation(async (url: string, options?: object) => {
      if (url === '/api/settings/display-settings') throw failure(500, 'Broken')
      return server(url, options)
    })
    const wrapper = await open()
    expect(find(wrapper, 'display-add-open').exists()).toBe(false)
    expect(find(wrapper, 'display-setup').exists()).toBe(false)
  })
})

describe('removing a display', () => {
  async function askToRemove(wrapper: Wrapper) {
    await editHallway(wrapper)
    await hallway(wrapper).find('[data-testid="display-remove"]').trigger('click')
  }

  it('asks first, and does nothing on Cancel', async () => {
    const wrapper = await open()
    await askToRemove(wrapper)
    expect(find(wrapper, 'confirm-title').text()).toBe('Remove Hallway?')
    await find(wrapper, 'confirm-dialog').find('button').trigger('click')
    expect(find(wrapper, 'confirm-dialog').exists()).toBe(false)
    await flushPromises()
    expect(writes()).toEqual([])
  })

  it('removes it on confirm, says so, and reads the preferences again', async () => {
    const wrapper = await open()
    await askToRemove(wrapper)
    const before = requests.filter(request => request.url === '/api/settings/preferences').length
    await find(wrapper, 'confirm-dialog').findAll('button')[1]!.trigger('click')
    await flushPromises()

    expect(writes()).toEqual([{ method: 'DELETE', url: '/api/settings/displays/hallway', body: undefined }])
    expect(find(wrapper, 'display-setup-note').text()).toContain('Removed Hallway')
    expect(hallway(wrapper).find('[data-testid="display-setup"]').exists()).toBe(false)
    expect(requests.filter(request => request.url === '/api/settings/preferences').length).toBe(before + 1)
  })

  it('shows what still uses the display when the server refuses', async () => {
    refuse = (method) => method === 'DELETE' ? refused({}, ['Hallway is still in the displays of the timer timer.pasta', 'Hallway is still in the displays of the trigger doorbell']) : null
    const wrapper = await open()
    await askToRemove(wrapper)
    await find(wrapper, 'confirm-dialog').findAll('button')[1]!.trigger('click')
    await flushPromises()

    const problems = hallway(wrapper).findAll('[data-testid="remove-problem"]').map(problem => problem.text())
    expect(problems).toEqual(['Hallway is still in the displays of the timer timer.pasta', 'Hallway is still in the displays of the trigger doorbell'])
    expect(status.displays.map(display => display.id)).toContain('hallway')
  })
})
