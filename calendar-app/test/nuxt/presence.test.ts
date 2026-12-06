import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import RemotePresence from '~/components/remote/RemotePresence.vue'
import PresencePanel from '~/components/settings/PresencePanel.vue'
import type { CommandInput } from '../../shared/display'
import type { PresenceDetailStatus, PresenceInputStatus, PresenceStatus } from '../../shared/presence'

// The presence panel on the Displays tab and the remote's Presence section,
// against a pretend `GET /api/displays/hallway/presence`. Their wording is in
// test/unit/display/presence.test.ts, and their looks in test/visual.

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }))
mockNuxtImport('$fetch', () => fetchMock)

const NOTHING: PresenceStatus = { present: null, camera: null, detail: null }
const radar = (changes: Partial<PresenceInputStatus> = {}): PresenceInputStatus => ({ id: 'radar', present: true, healthy: true, blind: false, ghosts: 0, distance_m: 2.1, ...changes })
const cameraInput = (changes: Partial<PresenceInputStatus> = {}): PresenceInputStatus => ({ id: 'cam', present: false, healthy: true, blind: false, ghosts: 2, people: 1, motion: 0.025, ...changes })
const detail = (changes: Partial<PresenceDetailStatus> = {}): PresenceDetailStatus => ({
  state: 'ON',
  mode: 'any',
  reason: 'The radar sees someone 2.10 m away',
  failed: false,
  inputs: [radar()],
  age_seconds: 4,
  ...changes,
})

let presence: PresenceStatus = NOTHING
let reads = 0

beforeEach(() => {
  presence = NOTHING
  reads = 0
  fetchMock.mockImplementation(async (url: string) => {
    if (url !== '/api/displays/hallway/presence') throw new Error(`Not found: ${url}`)
    reads++
    return structuredClone(presence)
  })
})

const mounted: { unmount: () => void }[] = []
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  vi.useRealTimers()
})

async function mountPanel() {
  const wrapper = await mountSuspended(PresencePanel, { props: { displayId: 'hallway' } })
  mounted.push(wrapper)
  await flushPromises()
  return wrapper
}

describe('the presence panel', () => {
  const find = (wrapper: Awaited<ReturnType<typeof mountPanel>>, id: string) => wrapper.find(`[data-testid="${id}"]`)

  it('says nothing until the Pi has spoken', async () => {
    const wrapper = await mountPanel()

    expect(reads).toBe(1)
    expect(find(wrapper, 'display-presence').exists()).toBe(false)
    expect(wrapper.find('section').exists()).toBe(false)
  })

  it('shows what pi/presence said while the details have not come, and says it is waiting', async () => {
    presence = { present: false, camera: null, detail: null }
    const wrapper = await mountPanel()

    expect(find(wrapper, 'presence-state').text()).toBe('Nobody')
    expect(find(wrapper, 'presence-waiting').text()).toBe('Waiting for the Pi\'s details')
    expect(wrapper.findAll('[data-testid="presence-input"]')).toHaveLength(0)
  })

  it('shows the state, the reason and an input with its extras, and no mode for one input', async () => {
    presence = { present: true, camera: null, detail: detail() }
    const wrapper = await mountPanel()

    expect(find(wrapper, 'presence-state').text()).toBe('Someone there')
    expect(find(wrapper, 'presence-reason').text()).toBe('The radar sees someone 2.10 m away')
    expect(find(wrapper, 'presence-mode').exists()).toBe(false)
    const row = wrapper.find('[data-testid="presence-input"][data-input="radar"]')
    expect(row.find('code').text()).toBe('radar')
    expect(row.find('[data-testid="presence-input-state"]').text()).toBe('Someone')
    expect(row.find('[data-testid="presence-input-health"]').text()).toBe('Working')
    expect(row.find('[data-testid="presence-input-extras"]').text()).toBe('2.10 m')
    expect(find(wrapper, 'presence-camera').exists()).toBe(false)
    expect(find(wrapper, 'presence-failed').exists()).toBe(false)
    expect(find(wrapper, 'presence-age').text()).toBe('Updated just now')
  })

  it('shows the mode and every input in order when there are several', async () => {
    presence = { present: true, camera: 'on', detail: detail({ mode: 'confirm', inputs: [radar(), cameraInput({ blind: true })] }) }
    const wrapper = await mountPanel()

    expect(find(wrapper, 'presence-mode').text()).toContain('Confirmed')
    const rows = wrapper.findAll('[data-testid="presence-input"]')
    expect(rows.map(row => row.attributes('data-input'))).toEqual(['radar', 'cam'])
    expect(rows[1]!.find('[data-testid="presence-input-state"]').text()).toBe('Nobody')
    expect(rows[1]!.find('[data-testid="presence-input-health"]').text()).toBe('Can\'t see')
    expect(rows[1]!.find('[data-testid="presence-input-extras"]').text()).toBe('1 person · Motion 2.5 % · 2 unconfirmed')
  })

  it('shows the camera switch, read-only', async () => {
    presence = { present: true, camera: 'off', detail: null }
    const wrapper = await mountPanel()

    expect(find(wrapper, 'presence-camera').text()).toBe('Off')
    expect(wrapper.find('button').exists()).toBe(false)
  })

  it('says when every sensor has failed', async () => {
    presence = { present: true, camera: null, detail: detail({ failed: true, inputs: [radar({ healthy: false, present: null })] }) }
    const wrapper = await mountPanel()

    expect(find(wrapper, 'presence-failed').text()).toBe('Every sensor has failed, so the last state stands.')
    expect(find(wrapper, 'presence-input-health').text()).toBe('Failed')
    expect(find(wrapper, 'presence-input-state').text()).toBe('Don\'t know')
  })

  it('says when the Pi has gone quiet', async () => {
    presence = { present: true, camera: null, detail: detail({ age_seconds: 185 }) }
    const wrapper = await mountPanel()

    expect(find(wrapper, 'presence-stale').text()).toBe('No word from the Pi for 3 minutes. The agent may be down.')
  })

  it('has no stale notice for a detail that is only a little old', async () => {
    presence = { present: true, camera: null, detail: detail({ age_seconds: 40 }) }
    const wrapper = await mountPanel()

    expect(find(wrapper, 'presence-stale').exists()).toBe(false)
    expect(find(wrapper, 'presence-age').text()).toBe('Updated 40 s ago')
  })

  it('asks again every 5 seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const wrapper = await mountPanel()
    expect(reads).toBe(1)

    presence = { present: true, camera: null, detail: detail() }
    await vi.advanceTimersByTimeAsync(5000)

    expect(reads).toBe(2)
    expect(find(wrapper, 'display-presence').exists()).toBe(true)
  })
})

describe('the remote\'s presence section', () => {
  const send = vi.fn<(command: CommandInput) => Promise<boolean>>()

  beforeEach(() => {
    send.mockReset()
    send.mockResolvedValue(true)
  })

  async function mountSection(autoPresence = true) {
    const wrapper = await mountSuspended(RemotePresence, { props: { displayId: 'hallway', autoPresence, send } })
    mounted.push(wrapper)
    await flushPromises()
    return wrapper
  }
  type Section = Awaited<ReturnType<typeof mountSection>>
  const find = (wrapper: Section, id: string) => wrapper.find(`[data-testid="${id}"]`)

  it('says nothing until the Pi has spoken', async () => {
    const wrapper = await mountSection()

    expect(find(wrapper, 'presence-section').exists()).toBe(false)
  })

  it('has the Auto presence switch, with the room\'s state as its hint', async () => {
    presence = { present: false, camera: null, detail: null }
    const wrapper = await mountSection(true)

    expect(find(wrapper, 'presence-section').find('h2').text()).toBe('Presence')
    expect(find(wrapper, 'auto-presence-toggle').attributes('aria-checked')).toBe('true')
    expect(find(wrapper, 'auto-presence-state').text()).toBe('Nobody')
    expect(find(wrapper, 'camera-toggle').exists()).toBe(false)
  })

  it('sends set_auto_presence with the opposite of what it shows', async () => {
    presence = { present: true, camera: null, detail: null }
    const wrapper = await mountSection(true)

    await find(wrapper, 'auto-presence-toggle').trigger('click')
    expect(send).toHaveBeenLastCalledWith({ type: 'set_auto_presence', auto_presence: false })

    await wrapper.setProps({ autoPresence: false })
    expect(find(wrapper, 'auto-presence-toggle').attributes('aria-checked')).toBe('false')
    await find(wrapper, 'auto-presence-toggle').trigger('click')
    expect(send).toHaveBeenLastCalledWith({ type: 'set_auto_presence', auto_presence: true })
  })

  it('has the camera switch only when the Pi has a camera', async () => {
    presence = { present: true, camera: 'on', detail: null }
    const wrapper = await mountSection()

    expect(find(wrapper, 'camera-toggle').attributes('aria-checked')).toBe('true')
    expect(find(wrapper, 'camera-state').text()).toBe('Used to tell if someone is there. Frames never leave the Pi.')
  })

  it('sends set_presence_camera, shows the asked-for value at once and reloads when the Pi has had time to answer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    presence = { present: true, camera: 'on', detail: null }
    const wrapper = await mountSection()
    expect(reads).toBe(1)

    // The Pi answers later than the tap, as it does.
    await find(wrapper, 'camera-toggle').trigger('click')
    await flushPromises()
    expect(send).toHaveBeenCalledWith({ type: 'set_presence_camera', on: false })
    expect(find(wrapper, 'camera-toggle').attributes('aria-checked')).toBe('false')
    expect(find(wrapper, 'camera-state').text()).toBe('Off. The other sensors decide.')

    presence = { present: true, camera: 'off', detail: null }
    await vi.advanceTimersByTimeAsync(1500)
    expect(reads).toBe(2)
    expect(find(wrapper, 'camera-toggle').attributes('aria-checked')).toBe('false')

    // And the other way.
    await find(wrapper, 'camera-toggle').trigger('click')
    expect(send).toHaveBeenLastCalledWith({ type: 'set_presence_camera', on: true })
    expect(find(wrapper, 'camera-toggle').attributes('aria-checked')).toBe('true')
  })

  it('goes back to what the Pi said when the send fails', async () => {
    presence = { present: true, camera: 'on', detail: null }
    send.mockResolvedValue(false)
    const wrapper = await mountSection()

    await find(wrapper, 'camera-toggle').trigger('click')
    await flushPromises()

    expect(send).toHaveBeenCalledWith({ type: 'set_presence_camera', on: false })
    expect(find(wrapper, 'camera-toggle').attributes('aria-checked')).toBe('true')
  })

  it('goes back to what the Pi said if it never answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    presence = { present: true, camera: 'on', detail: null }
    const wrapper = await mountSection()

    await find(wrapper, 'camera-toggle').trigger('click')
    await flushPromises()
    expect(find(wrapper, 'camera-toggle').attributes('aria-checked')).toBe('false')

    await vi.advanceTimersByTimeAsync(6000)
    expect(find(wrapper, 'camera-toggle').attributes('aria-checked')).toBe('true')
  })
})
