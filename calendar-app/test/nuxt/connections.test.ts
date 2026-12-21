import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import ConnectionsEditor from '~/components/settings/ConnectionsEditor.vue'
import { PIN_ERRORS, PIN_HEADER } from '../../shared/remote'
import type { ConnectionSettings, ConnectionsStatus, HomeAssistantUpdate, MqttUpdate, PinUpdate } from '../../shared/settings'

// The connection forms of the System and Home Assistant tabs (issue 207) against a pretend server that
// answers GET /api/settings/connection-settings and the writes as the real
// routes do (shared/settings.ts). Nothing here ever holds a secret's value.

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }))
mockNuxtImport('$fetch', () => fetchMock)

const PIN_KEY = 'wallcal.remote.pin'

const full = (): ConnectionSettings => ({
  homeassistant: { url: 'http://homeassistant.local:8123', token: 'saved' },
  mqtt: { url: 'mqtt://mosquitto:1883', username: 'saved', password: 'not_set', client_id: 'wallcal', discovery: true, discovery_prefix: 'homeassistant' },
  pin: 'saved',
})

const off = (): ConnectionSettings => ({ homeassistant: null, mqtt: null, pin: 'not_set' })

const linkStatus: ConnectionsStatus = {
  mqtt: { configured: true, broker: 'mqtt://mosquitto:1883', discovery: true, connected: 1, total: 1 },
  homeassistant: { configured: true, state: 'ok', error: null, checked_at: null },
}

let current: ConnectionSettings
let requests: { method: string, url: string, body: unknown, pin: string | null }[]
/** What the next write answers with instead of applying it, when set. */
let refuse: (() => never) | null
/** The PIN the pretend server wants, or null. */
let serverPin: string | null

function failure(code: number, message: string, data?: unknown) {
  return Object.assign(new Error(`${code}`), { statusCode: code, data: { statusCode: code, message, data } })
}

function server(url: string, options: { method?: string, body?: unknown, headers?: Record<string, string> } = {}) {
  const method = options.method ?? 'GET'
  const sentPin = options.headers?.[PIN_HEADER] ?? null
  requests.push({ method, url, body: options.body, pin: sentPin })
  if (method === 'GET') {
    if (url === '/api/settings/connection-settings') return structuredClone(current)
    if (url === '/api/settings/connections') return structuredClone(linkStatus)
    if (url === '/api/remote') return { pin_required: serverPin !== null }
    throw failure(404, `Not found: ${url}`)
  }
  if (url === '/api/remote/pin') {
    if (sentPin !== serverPin) throw failure(401, PIN_ERRORS.wrong)
    return undefined
  }
  if (serverPin !== null && sentPin === null) throw failure(401, PIN_ERRORS.missing)
  if (serverPin !== null && sentPin !== serverPin) throw failure(401, PIN_ERRORS.wrong)
  if (refuse) refuse()
  if (url === '/api/settings/homeassistant') {
    if (method === 'DELETE') current.homeassistant = null
    else {
      const body = options.body as HomeAssistantUpdate
      current.homeassistant = { url: body.url, token: body.token !== undefined ? 'saved' : current.homeassistant?.token ?? 'not_set' }
    }
  } else if (url === '/api/settings/mqtt') {
    if (method === 'DELETE') current.mqtt = null
    else {
      const body = options.body as MqttUpdate
      const was = current.mqtt
      current.mqtt = {
        url: body.url,
        username: body.username === null ? 'not_set' : body.username !== undefined ? 'saved' : was?.username ?? 'not_set',
        password: body.password === null ? 'not_set' : body.password !== undefined ? 'saved' : was?.password ?? 'not_set',
        client_id: body.client_id ?? was?.client_id ?? 'wallcal',
        discovery: body.discovery ?? was?.discovery ?? true,
        discovery_prefix: body.discovery_prefix ?? was?.discovery_prefix ?? 'homeassistant',
      }
    }
  } else if (url === '/api/settings/pin') {
    const { pin } = options.body as PinUpdate
    serverPin = pin
    current.pin = pin === null ? 'not_set' : 'saved'
  } else {
    throw failure(404, `Not found: ${url}`)
  }
  return structuredClone(current)
}

const mounted: { unmount: () => void }[] = []

async function mountEditor() {
  const wrapper = await mountSuspended(ConnectionsEditor, { props: { show: ['pin', 'homeassistant', 'mqtt'] } })
  mounted.push(wrapper)
  await flushPromises()
  return wrapper
}

const writes = () => requests.filter(request => request.method !== 'GET' && request.url !== '/api/remote/pin')
const lastWrite = () => writes().at(-1)

beforeEach(() => {
  fetchMock.mockImplementation(async (url: string, options?: object) => server(url, options))
  current = full()
  requests = []
  refuse = null
  serverPin = null
  localStorage.clear()
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  vi.restoreAllMocks()
})

describe('the connection forms', () => {
  it('shows each secret as set, not set or from the environment, and never a value', async () => {
    current.homeassistant!.token = 'environment'
    const wrapper = await mountEditor()

    expect(wrapper.find('[data-testid="ha-token-state"]').text()).toBe('Set in the environment (overrides what is saved here)')
    expect(wrapper.find('[data-testid="mqtt-username-state"]').text()).toBe('Set')
    expect(wrapper.find('[data-testid="mqtt-password-input"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="pin-state"]').text()).toBe('Set')
    expect((wrapper.find('[data-testid="ha-url-input"]').element as HTMLInputElement).value).toBe('http://homeassistant.local:8123')
    expect(wrapper.find('input[type="password"]').exists()).toBe(true)
    expect(wrapper.findAll('input[type="password"]').every(input => (input.element as HTMLInputElement).value === '')).toBe(true)
  })

  it('shows the live link beside Home Assistant and MQTT', async () => {
    const wrapper = await mountEditor()

    expect(wrapper.find('[data-testid="connection-homeassistant-chip"]').text()).toContain('Connected')
    expect(wrapper.find('[data-testid="connection-mqtt-chip"]').text()).toContain('Connected')
  })

  it('says so when the settings can\'t be read', async () => {
    fetchMock.mockImplementation(async () => { throw new TypeError('Failed to fetch') })
    const wrapper = await mountEditor()

    expect(wrapper.find('[data-testid="connections-failed"]').exists()).toBe(true)
  })

  it('offers Set up for Home Assistant and MQTT when they are off', async () => {
    current = off()
    const wrapper = await mountEditor()

    expect(wrapper.find('[data-testid="ha-off-state"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mqtt-off-state"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="pin-state"]').text()).toContain('Not set')
    await wrapper.find('[data-testid="ha-setup"]').trigger('click')
    expect(wrapper.find('[data-testid="ha-url-input"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="ha-token-input"]').exists()).toBe(true)
  })
})

describe('Home Assistant', () => {
  it('saves a new address without the token, which it leaves alone', async () => {
    const wrapper = await mountEditor()

    await wrapper.find('[data-testid="ha-url-input"]').setValue('http://ha.local:8123')
    await wrapper.find('[data-testid="connection-homeassistant"] [data-testid="save"]').trigger('click')
    await flushPromises()

    expect(lastWrite()).toMatchObject({ method: 'PUT', url: '/api/settings/homeassistant', body: { url: 'http://ha.local:8123' } })
    expect(lastWrite()!.body).not.toHaveProperty('token')
    expect(wrapper.find('[data-testid="connection-homeassistant"] [data-testid="connection-outcome"]').text()).toContain('Saved')
  })

  it('sends a replaced token', async () => {
    const wrapper = await mountEditor()

    await wrapper.find('[data-testid="ha-token-replace"]').trigger('click')
    await wrapper.find('[data-testid="ha-token-input"]').setValue('new-token')
    await wrapper.find('[data-testid="connection-homeassistant"] [data-testid="save"]').trigger('click')
    await flushPromises()

    expect(lastWrite()!.body).toEqual({ url: 'http://homeassistant.local:8123', token: 'new-token' })
    // The box closes again and holds nothing.
    expect(wrapper.find('[data-testid="ha-token-state"]').text()).toBe('Set')
  })

  it('needs a token to set up, and says so without asking the server', async () => {
    current = off()
    const wrapper = await mountEditor()

    await wrapper.find('[data-testid="ha-setup"]').trigger('click')
    await wrapper.find('[data-testid="ha-url-input"]').setValue('http://ha.local:8123')
    await wrapper.find('[data-testid="connection-homeassistant"] [data-testid="save"]').trigger('click')
    await flushPromises()

    expect(writes()).toHaveLength(0)
    expect(wrapper.find('[data-testid="connection-homeassistant"] [data-testid="field-error"]').text()).toBe('Token is needed')

    await wrapper.find('[data-testid="ha-token-input"]').setValue('abc')
    await wrapper.find('[data-testid="connection-homeassistant"] [data-testid="save"]').trigger('click')
    await flushPromises()
    expect(lastWrite()!.body).toEqual({ url: 'http://ha.local:8123', token: 'abc' })
    expect(wrapper.find('[data-testid="ha-url-input"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="ha-token-state"]').text()).toBe('Set')
  })

  it('shows the server\'s problem with a field, and keeps what was typed', async () => {
    refuse = () => { throw failure(400, 'Not saved', { fields: { url: 'must be an http or https address' }, problems: [] }) }
    const wrapper = await mountEditor()

    await wrapper.find('[data-testid="ha-url-input"]').setValue('ftp://nope')
    await wrapper.find('[data-testid="connection-homeassistant"] [data-testid="save"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="connection-homeassistant"] [data-testid="field-error"]').text()).toBe('Address must be an http or https address')
    expect((wrapper.find('[data-testid="ha-url-input"]').element as HTMLInputElement).value).toBe('ftp://nope')
    expect(wrapper.find('[data-testid="connection-outcome"]').text()).toContain('Not saved')
  })

  it('asks before turning it off, and shows a refusal as a problem', async () => {
    refuse = () => { throw failure(400, 'Not saved', { fields: {}, problems: ['weather: reads a Home Assistant entity'] }) }
    const wrapper = await mountEditor()

    await wrapper.find('[data-testid="ha-off"]').trigger('click')
    expect(wrapper.find('[data-testid="confirm-title"]').text()).toBe('Turn off Home Assistant?')
    expect(writes()).toHaveLength(0)

    await wrapper.find('[data-testid="confirm-cancel"]').trigger('click')
    expect(wrapper.find('[data-testid="confirm-dialog"]').exists()).toBe(false)
    expect(writes()).toHaveLength(0)

    await wrapper.find('[data-testid="ha-off"]').trigger('click')
    await wrapper.find('[data-testid="confirm-ok"]').trigger('click')
    await flushPromises()
    expect(lastWrite()).toMatchObject({ method: 'DELETE', url: '/api/settings/homeassistant' })
    expect(wrapper.find('[data-testid="connection-problem"]').text()).toContain('reads a Home Assistant entity')
    expect(wrapper.find('[data-testid="ha-url-input"]').exists()).toBe(true)

    refuse = null
    await wrapper.find('[data-testid="ha-off"]').trigger('click')
    await wrapper.find('[data-testid="confirm-ok"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="ha-off-state"]').exists()).toBe(true)
  })

  it('says the environment wins when a token is replaced there', async () => {
    current.homeassistant!.token = 'environment'
    const wrapper = await mountEditor()

    await wrapper.find('[data-testid="ha-token-replace"]').trigger('click')
    expect(wrapper.find('[data-testid="ha-token-env-note"]').text()).toContain('environment')
  })

  it('says so when the server can\'t be reached', async () => {
    const wrapper = await mountEditor()
    fetchMock.mockImplementation(async () => { throw new TypeError('Failed to fetch') })

    await wrapper.find('[data-testid="ha-url-input"]').setValue('http://x')
    await wrapper.find('[data-testid="connection-homeassistant"] [data-testid="save"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="connection-outcome"]').text()).toContain('reach')
  })
})

describe('MQTT', () => {
  it('sends only what changed, and null to clear the username', async () => {
    const wrapper = await mountEditor()
    const section = wrapper.find('[data-testid="connection-mqtt"]')

    await section.find('[data-testid="mqtt-username-clear"]').trigger('click')
    expect(section.find('[data-testid="mqtt-username-state"]').text()).toBe('Will be cleared when you save')
    await section.find('[data-testid="mqtt-password-input"]').setValue('hunter2')
    await section.find('[data-testid="mqtt-client-input"]').setValue('wall')
    await section.find('[data-testid="mqtt-discovery"]').trigger('click')
    await section.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(lastWrite()).toMatchObject({ method: 'PUT', url: '/api/settings/mqtt' })
    expect(lastWrite()!.body).toEqual({ url: 'mqtt://mosquitto:1883', username: null, password: 'hunter2', client_id: 'wall', discovery: false })
    expect(wrapper.find('[data-testid="connection-mqtt"] [data-testid="mqtt-username-input"]').exists()).toBe(true)
  })

  it('hides the prefix while discovery is off', async () => {
    const wrapper = await mountEditor()
    const section = wrapper.find('[data-testid="connection-mqtt"]')

    expect(section.find('[data-testid="mqtt-prefix-input"]').exists()).toBe(true)
    await section.find('[data-testid="mqtt-discovery"]').trigger('click')
    expect(section.find('[data-testid="mqtt-prefix-input"]').exists()).toBe(false)
  })

  it('sets MQTT up from nothing, with the defaults', async () => {
    current = off()
    const wrapper = await mountEditor()
    const section = wrapper.find('[data-testid="connection-mqtt"]')

    await section.find('[data-testid="mqtt-setup"]').trigger('click')
    await section.find('[data-testid="mqtt-url-input"]').setValue('mqtt://broker:1883')
    await section.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(lastWrite()!.body).toEqual({ url: 'mqtt://broker:1883', client_id: 'wallcal', discovery: true, discovery_prefix: 'homeassistant' })
    expect(wrapper.find('[data-testid="connection-mqtt"] [data-testid="mqtt-off"]').exists()).toBe(true)
  })

  it('shows a refused field under it', async () => {
    refuse = () => { throw failure(400, 'Not saved', { fields: { client_id: 'must be 1 to 64 letters' }, problems: [] }) }
    const wrapper = await mountEditor()
    const section = wrapper.find('[data-testid="connection-mqtt"]')

    await section.find('[data-testid="mqtt-client-input"]').setValue('no spaces')
    await section.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(section.find('[data-testid="field-error"]').text()).toBe('Client id must be 1 to 64 letters')
  })

  it('asks before turning MQTT off', async () => {
    const wrapper = await mountEditor()

    await wrapper.find('[data-testid="mqtt-off"]').trigger('click')
    expect(wrapper.find('[data-testid="confirm-title"]').text()).toBe('Turn off MQTT?')
    expect(writes()).toHaveLength(0)
    await wrapper.find('[data-testid="confirm-ok"]').trigger('click')
    await flushPromises()

    expect(lastWrite()).toMatchObject({ method: 'DELETE', url: '/api/settings/mqtt' })
    expect(wrapper.find('[data-testid="mqtt-off-state"]').exists()).toBe(true)
  })
})

describe('the PIN', () => {
  it('sets a PIN and keeps it in this browser', async () => {
    current.pin = 'not_set'
    const wrapper = await mountEditor()

    await wrapper.find('[data-testid="pin-change"]').trigger('click')
    await wrapper.find('[data-testid="new-pin-input"]').setValue('12')
    await wrapper.find('[data-testid="pin-save"]').trigger('click')
    await flushPromises()
    expect(writes()).toHaveLength(0)
    expect(wrapper.find('[data-testid="connection-pin"] [data-testid="field-error"]').text()).toBe('The PIN must be 4 to 12 digits')

    await wrapper.find('[data-testid="new-pin-input"]').setValue('4821')
    await wrapper.find('[data-testid="pin-save"]').trigger('click')
    await flushPromises()

    expect(lastWrite()).toMatchObject({ method: 'PUT', url: '/api/settings/pin', body: { pin: '4821' }, pin: null })
    expect(localStorage.getItem(PIN_KEY)).toBe('4821')
    expect(wrapper.find('[data-testid="pin-state"]').text()).toBe('Set')
  })

  it('changes it with the current PIN, then keeps the new one', async () => {
    serverPin = '1111'
    localStorage.setItem(PIN_KEY, '1111')
    const wrapper = await mountEditor()

    await wrapper.find('[data-testid="pin-change"]').trigger('click')
    await wrapper.find('[data-testid="new-pin-input"]').setValue('2222')
    await wrapper.find('[data-testid="pin-save"]').trigger('click')
    await flushPromises()

    expect(lastWrite()).toMatchObject({ body: { pin: '2222' }, pin: '1111' })
    expect(localStorage.getItem(PIN_KEY)).toBe('2222')
  })

  it('asks for the current PIN when this browser has none, and goes on once it is typed', async () => {
    serverPin = '1111'
    const wrapper = await mountEditor()

    await wrapper.find('[data-testid="ha-url-input"]').setValue('http://x:8123')
    await wrapper.find('[data-testid="connection-homeassistant"] [data-testid="save"]').trigger('click')
    await flushPromises()
    const dialog = wrapper.findComponent({ name: 'SettingsPinDialog' })
    expect(dialog.exists()).toBe(true)
    // The first try was refused for want of a PIN, so nothing is saved yet.
    expect(current.homeassistant!.url).toBe('http://homeassistant.local:8123')

    dialog.vm.$emit('submit', '1111')
    await flushPromises()

    expect(wrapper.findComponent({ name: 'SettingsPinDialog' }).exists()).toBe(false)
    expect(lastWrite()).toMatchObject({ body: { url: 'http://x:8123' }, pin: '1111' })
    expect(current.homeassistant!.url).toBe('http://x:8123')
  })

  it('turns it off after a confirm, and forgets it in this browser', async () => {
    serverPin = '1111'
    localStorage.setItem(PIN_KEY, '1111')
    const wrapper = await mountEditor()

    await wrapper.find('[data-testid="pin-off"]').trigger('click')
    expect(wrapper.find('[data-testid="confirm-title"]').text()).toBe('Turn off the PIN?')
    expect(writes()).toHaveLength(0)
    await wrapper.find('[data-testid="confirm-ok"]').trigger('click')
    await flushPromises()

    expect(lastWrite()).toMatchObject({ method: 'PUT', url: '/api/settings/pin', body: { pin: null }, pin: '1111' })
    expect(localStorage.getItem(PIN_KEY)).toBeNull()
    expect(wrapper.find('[data-testid="pin-state"]').text()).toContain('Not set')
  })

  it('offers no Turn off for a PIN that comes from the environment, and says so', async () => {
    current.pin = 'environment'
    const wrapper = await mountEditor()

    expect(wrapper.find('[data-testid="pin-state"]').text()).toContain('environment')
    expect(wrapper.find('[data-testid="pin-off"]').exists()).toBe(false)
    await wrapper.find('[data-testid="pin-change"]').trigger('click')
    expect(wrapper.find('[data-testid="pin-env-note"]').exists()).toBe(true)
  })
})
