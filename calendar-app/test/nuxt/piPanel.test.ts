import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import PiPanel from '~/components/settings/PiPanel.vue'
import type { PiSettingsResult, PiSettingsState, PiSettingsStatus } from '../../shared/piSettings'

// The Pi agent's section on a display's card (issue 219), against a pretend
// `/api/settings/displays/hallway/pi`. The logic is in
// test/unit/shared/piSettings.test.ts.

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }))
mockNuxtImport('$fetch', () => fetchMock)

const URL = '/api/settings/displays/hallway/pi'

function settings(changes: Partial<PiSettingsState> = {}): PiSettingsState {
  return {
    schema: 1,
    revision: 2,
    agent_version: '0.9.0',
    editable: true,
    available: { sensors: { button: false, presence: true, light: false }, inputs: [{ id: 'cam', type: 'camera' }] },
    values: { 'presence.inputs.cam.light': false },
    source: { 'presence.inputs.cam.light': 'file' },
    ...changes,
  }
}

let status: PiSettingsStatus = { connected: false, state: null }
let answer: PiSettingsResult = { request_id: 'x', ok: true, revision: 3, applied: 'reloading', errors: [] }
const sent: unknown[] = []
let restarts = 0
let snapshot: unknown = { ok: true, jpeg: '/9j/AAAA', width: 480, height: 270 }

beforeEach(() => {
  status = { connected: false, state: null }
  answer = { request_id: 'x', ok: true, revision: 3, applied: 'reloading', errors: [] }
  sent.length = 0
  restarts = 0
  snapshot = { ok: true, jpeg: '/9j/AAAA', width: 480, height: 270 }
  fetchMock.mockImplementation(async (url: string, options?: { method?: string, body?: unknown }) => {
    if (url === '/api/remote') return { pin_required: false }
    if (url === `${URL}/snapshot` && options?.method === 'POST') return structuredClone(snapshot)
    if (url !== URL && url !== `${URL}/restart`) throw new Error(`Not found: ${url}`)
    if (url === `${URL}/restart` && options?.method === 'POST') {
      restarts++
      return structuredClone({ ...answer, applied: 'reloading' })
    }
    if (options?.method === 'PUT') {
      sent.push(options.body)
      return structuredClone(answer)
    }
    return structuredClone(status)
  })
})

const mounted: { unmount: () => void }[] = []
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
})

async function mountPanel() {
  const wrapper = await mountSuspended(PiPanel, { props: { displayId: 'hallway', pin: usePinRequest('unreachable') } })
  mounted.push(wrapper)
  await flushPromises()
  return wrapper
}

const find = (wrapper: Awaited<ReturnType<typeof mountPanel>>, id: string) => wrapper.find(`[data-testid="${id}"]`)

describe('the Pi agent panel', () => {
  it('says nothing until the agent has published its settings', async () => {
    const wrapper = await mountPanel()
    expect(find(wrapper, 'display-pi').exists()).toBe(false)
  })

  it('shows the settings as last said, and can\'t send while the Pi is not connected', async () => {
    status = { connected: false, state: settings() }
    const wrapper = await mountPanel()

    expect(find(wrapper, 'pi-summary').text()).toBe('Version 0.9.0 · Not connected')
    expect(find(wrapper, 'pi-offline').exists()).toBe(true)
    expect(find(wrapper, 'pi-light-on').attributes('disabled')).toBeDefined()
  })

  it('turns the camera light on with a scale, and says the agent is restarting', async () => {
    status = { connected: true, state: settings() }
    const wrapper = await mountPanel()

    await find(wrapper, 'pi-light-on').setValue(true)
    await find(wrapper, 'pi-light-scale').setValue('1.3')
    await find(wrapper, 'save').trigger('click')
    await flushPromises()

    expect(sent).toEqual([{ base_revision: 2, changes: { 'presence.inputs.cam.light': { scale: 1.3 } }, reset: [] }])
    expect(find(wrapper, 'pi-outcome').text()).toBe('Saved. The agent is restarting to use it, which takes a few seconds.')
  })

  it('shows what the agent refused', async () => {
    status = { connected: true, state: settings() }
    answer = { request_id: 'x', ok: false, revision: 2, applied: null, errors: [{ path: 'presence.inputs.cam.light', message: 'scale must be 0.01 to 100' }] }
    const wrapper = await mountPanel()

    await find(wrapper, 'pi-light-on').setValue(true)
    await find(wrapper, 'save').trigger('click')
    await flushPromises()

    expect(find(wrapper, 'pi-outcome').text()).toBe('The Pi agent didn\'t take that')
    expect(find(wrapper, 'pi-problem').text()).toBe('presence.inputs.cam.light: scale must be 0.01 to 100')
  })

  it('puts a light changed here back to the config file\'s', async () => {
    status = { connected: true, state: settings({ values: { 'presence.inputs.cam.light': { scale: 1, gain_unity: null } }, source: { 'presence.inputs.cam.light': 'remote' } }) }
    const wrapper = await mountPanel()

    expect(find(wrapper, 'pi-summary').text()).toBe('Version 0.9.0 · 1 setting changed here')
    await find(wrapper, 'pi-light-reset').trigger('click')
    await flushPromises()

    expect(sent).toEqual([{ base_revision: 2, changes: {}, reset: ['presence.inputs.cam.light'] }])
  })

  it('edits the presence settings, showing the fields of the mode chosen', async () => {
    status = {
      connected: true,
      state: settings({
        available: { sensors: { button: false, presence: true, light: false }, inputs: [{ id: 'radar', type: 'ld2410_uart' }, { id: 'cam', type: 'camera' }] },
        values: { 'presence.hold_ms': 500, 'presence.fusion.mode': 'any', 'presence.fusion.hold_ms': 0, 'presence.fusion.on_score': 1, 'presence.fusion.off_score': 0.4, 'presence.inputs.radar.hold_ms': 500, 'presence.inputs.radar.roles': null, 'presence.inputs.cam.light': false },
        source: {},
      }),
    }
    const wrapper = await mountPanel()

    expect(find(wrapper, 'pi-field-presence.fusion.on_score').exists()).toBe(false)
    await find(wrapper, 'pi-field-presence.fusion.mode').setValue('score')
    await find(wrapper, 'pi-field-presence.fusion.on_score').setValue('1.5')
    await find(wrapper, 'pi-role-presence.inputs.radar.roles-confirm').setValue(true)
    await find(wrapper, 'pi-field-presence.hold_ms').setValue('-5')
    expect(wrapper.find('[data-pref="presence.hold_ms"] [data-testid="field-error"]').text()).toBe('At least 0')
    await find(wrapper, 'save').trigger('click')
    expect(sent).toEqual([])
    await find(wrapper, 'pi-field-presence.hold_ms').setValue('')
    await find(wrapper, 'save').trigger('click')
    await flushPromises()

    expect(sent).toEqual([{ base_revision: 2, changes: { 'presence.hold_ms': null, 'presence.fusion.mode': 'score', 'presence.fusion.on_score': 1.5, 'presence.inputs.radar.roles': ['confirm'] }, reset: [] }])
  })

  it('sets the camera\'s off hours and switches person detection off', async () => {
    status = {
      connected: true,
      state: settings({
        values: { 'presence.inputs.cam.hold_ms': 500, 'presence.inputs.cam.off_hours': null, 'presence.inputs.cam.person.enabled': true, 'presence.inputs.cam.light': false },
        source: {},
      }),
    }
    const wrapper = await mountPanel()

    await find(wrapper, 'pi-window-presence.inputs.cam.off_hours-from').setValue('23:00')
    await find(wrapper, 'pi-window-presence.inputs.cam.off_hours-to').setValue('06:30')
    await find(wrapper, 'pi-field-presence.inputs.cam.person.enabled').setValue(false)
    await find(wrapper, 'save').trigger('click')
    await flushPromises()

    expect(sent).toEqual([{ base_revision: 2, changes: { 'presence.inputs.cam.off_hours': { from: '23:00', to: '06:30' }, 'presence.inputs.cam.person.enabled': false }, reset: [] }])
  })

  it('restarts the agent, and only while the Pi is connected', async () => {
    status = { connected: true, state: settings() }
    const wrapper = await mountPanel()

    await find(wrapper, 'pi-restart').trigger('click')
    await flushPromises()

    expect(restarts).toBe(1)
    expect(find(wrapper, 'pi-restart-outcome').text()).toBe('The agent is restarting. It is back in a few seconds.')
  })

  it('can\'t restart an agent that isn\'t connected', async () => {
    status = { connected: false, state: settings() }
    const wrapper = await mountPanel()
    expect(find(wrapper, 'pi-restart').attributes('disabled')).toBeDefined()
  })
})

describe('the motion mask', () => {
  /** Clicks the frame at fractions of its size, the frame being 480 by 270 at the page's top left. */
  async function clickAt(wrapper: Awaited<ReturnType<typeof mountPanel>>, x: number, y: number) {
    const frame = find(wrapper, 'pi-mask-frame')
    ;(frame.element as SVGSVGElement).getBoundingClientRect = () => ({ left: 0, top: 0, width: 480, height: 270, right: 480, bottom: 270, x: 0, y: 0, toJSON: () => ({}) })
    await frame.trigger('click', { clientX: x * 480, clientY: y * 270 })
  }

  it('takes a picture only when asked, and draws an area to ignore on it', async () => {
    status = { connected: true, state: settings() }
    const wrapper = await mountPanel()
    expect(find(wrapper, 'pi-mask-picture').exists()).toBe(false)
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/snapshot'))).toBe(false)

    await find(wrapper, 'pi-mask-snapshot').trigger('click')
    await flushPromises()
    expect(find(wrapper, 'pi-mask-picture').attributes('href')).toBe('data:image/jpeg;base64,/9j/AAAA')

    await find(wrapper, 'pi-mask-add').trigger('click')
    await clickAt(wrapper, 0.5, 0)
    await clickAt(wrapper, 1, 0)
    expect(find(wrapper, 'pi-mask-finish').attributes('disabled')).toBeDefined()
    await clickAt(wrapper, 1, 0.5)
    await find(wrapper, 'pi-mask-finish').trigger('click')
    expect(find(wrapper, 'pi-mask-area-0').exists()).toBe(true)

    await find(wrapper, 'save').trigger('click')
    await flushPromises()
    expect(sent).toEqual([{ base_revision: 2, changes: { 'presence.inputs.cam.motion.mask': [[[0.5, 0], [1, 0], [1, 0.5]]] }, reset: [] }])
  })

  it('removes an area, and says why the camera took no picture', async () => {
    status = { connected: true, state: settings({ values: { 'presence.inputs.cam.light': false, 'presence.inputs.cam.motion.mask': [[[0, 0], [0.2, 0], [0.2, 0.2]]] } }) }
    snapshot = { ok: false, error: 'the camera is switched off' }
    const wrapper = await mountPanel()

    await find(wrapper, 'pi-mask-snapshot').trigger('click')
    await flushPromises()
    expect(find(wrapper, 'pi-mask-refused').text()).toBe('The camera didn\'t take a picture: the camera is switched off.')

    await find(wrapper, 'pi-mask-remove-0').trigger('click')
    await find(wrapper, 'save').trigger('click')
    await flushPromises()
    expect(sent).toEqual([{ base_revision: 2, changes: { 'presence.inputs.cam.motion.mask': [] }, reset: [] }])
  })
})
