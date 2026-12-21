import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, fetch, setup, url } from '@nuxt/test-utils/e2e'
import type { DisplaySettings, ServerMessage } from '../../shared/display'
import type { BehaviourSettings, HomeAssistantFeatureSettings, SettingsRefusal } from '../../shared/settings'
import { builtApp } from '../helpers/builtApp'

// The settings tabs' Home Assistant features and behaviour settings (issue 207):
// the weather, the next alarm, timers, cameras and triggers, the time zone and
// events kept, the button and the brightness curve, saved into the config in
// the database and followed with no restart. Home Assistant is in the config
// but not there: the services only need to start and stop. The tests build on
// each other, in order.
const appDir = fileURLToPath(new URL('../..', import.meta.url))

describe('the Home Assistant features and behaviour API', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wallcal-e2e-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const TOKEN = 'ha-token-SECRET-features-0123456789'
  const CAMERA_SECRET = 'camera-SECRET-token-42'
  const json = { 'content-type': 'application/json' }

  const configFile = join(dir, 'config.yaml')
  const dev = readFileSync(join(appDir, 'config.dev.yaml'), 'utf8').replaceAll('file:./', `file:${appDir}/`)
  writeFileSync(configFile, `${dev}\nhomeassistant:\n  url: http://127.0.0.1:9\n  token: ${TOKEN}\n`)

  await setup({ ...builtApp, env: { WALLCAL_CONFIG_FILE: configFile, WALLCAL_DATA_DIR: join(dir, 'data') } })

  async function send(method: string, path: string, body?: unknown) {
    const response = await fetch(path, { method, headers: json, body: body === undefined ? undefined : JSON.stringify(body) })
    const text = await response.text()
    for (const secret of [TOKEN, CAMERA_SECRET]) expect(text, `${method} ${path} holds a secret`).not.toContain(secret)
    return { status: response.status, data: text ? JSON.parse(text) as Record<string, unknown> : {} }
  }
  const refusal = (answer: { data: Record<string, unknown> }) => answer.data.data as SettingsRefusal
  const features = () => $fetch<HomeAssistantFeatureSettings>('/api/settings/home-assistant-settings')

  /** A wall's socket, collecting what the server sends. */
  function connect(query: string) {
    const socket = new WebSocket(url(`/_ws?${query}`).replace(/^http/, 'ws'))
    const messages: ServerMessage[] = []
    socket.addEventListener('message', event => messages.push(JSON.parse(String(event.data)) as ServerMessage))
    const opened = new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve())
      socket.addEventListener('error', () => reject(new Error('the socket did not open')))
    })
    async function next(match: (message: ServerMessage) => boolean, from = 0): Promise<ServerMessage> {
      const deadline = Date.now() + 10_000
      for (;;) {
        const found = messages.slice(from).find(match)
        if (found) return found
        if (Date.now() > deadline) throw new Error(`no matching message, got ${JSON.stringify(messages)}`)
        await new Promise(resolve => setTimeout(resolve, 100))
      }
    }
    return { socket, messages, opened, next }
  }

  it('reads the features and the behaviour settings, with no secret', async () => {
    const ha = await send('GET', '/api/settings/home-assistant-settings')
    expect(ha.status).toBe(200)
    expect(ha.data).toMatchObject({ homeassistant: true, weather: null, alarm: null, timers: null, cameras: [], triggers: [] })

    const behaviour = await send('GET', '/api/settings/behaviour-settings')
    expect(behaviour.data).toMatchObject({ timezone: 'Europe/London', sync: { months_back: expect.any(Number), months_ahead: expect.any(Number) }, button: { single: 'next_view' } })
  })

  it('sets up the weather and the alarm, names a wrong field, and turns them off', async () => {
    expect((await send('PUT', '/api/settings/weather', { entity_id: 'weather.home' })).data).toMatchObject({ weather: { entity_id: 'weather.home', poll_seconds: 600 } })

    const wrong = await send('PUT', '/api/settings/alarm', { entity_id: 'light.kitchen' })
    expect(wrong.status).toBe(400)
    expect(refusal(wrong).fields).toEqual({ entity_id: 'must be a sensor or input_datetime entity id like "sensor.phone_next_alarm"' })

    expect((await send('PUT', '/api/settings/alarm', { entity_id: 'sensor.phone_next_alarm', poll_seconds: 60 })).status).toBe(200)
    expect((await send('DELETE', '/api/settings/weather')).data).toMatchObject({ weather: null, alarm: { entity_id: 'sensor.phone_next_alarm' } })
  })

  it('replaces the timers, refusing a display that is not there', async () => {
    const unknown = await send('PUT', '/api/settings/timers', { entities: [{ entity_id: 'timer.pasta', displays: ['garage'] }] })
    expect(refusal(unknown).fields).toEqual({ 'entities[0].displays[0]': 'unknown display "garage" (must be the id of an entry in displays)' })

    await send('PUT', '/api/settings/timers', { entities: [{ entity_id: 'timer.pasta' }] })
    expect((await features()).timers).toEqual({ entities: [{ entity_id: 'timer.pasta', displays: null }], poll_seconds: 30, done_seconds: 60 })
  })

  it('adds a camera that a wall is told about and the control takes at once, and never gives its address back', async () => {
    const wall = connect('display=hallway&role=display')
    await wall.opened
    await wall.next(message => message.type === 'settings.updated')
    const before = wall.messages.length

    const added = await send('POST', '/api/settings/cameras', { id: 'door', name: 'Front door', url: `http://go2rtc.local:1984/api/stream.mp4?src=door&token=${CAMERA_SECRET}` })
    expect(added.status).toBe(201)
    expect((added.data as unknown as HomeAssistantFeatureSettings).cameras).toEqual([{ id: 'door', name: 'Front door', kind: 'auto', shown_as: 'video', where: 'go2rtc.local:1984/api/stream.mp4' }])

    const told = await wall.next(message => message.type === 'settings.updated' && message.settings.cameras.length > 0, before)
    expect(told).toMatchObject({ settings: { cameras: [{ id: 'door', name: 'Front door' }] } })
    wall.socket.close()

    const shown = await fetch('/api/displays/hallway/commands', { method: 'POST', headers: json, body: JSON.stringify({ type: 'set_camera', camera: 'door' }) })
    expect(shown.status).toBe(200)
    await fetch('/api/displays/hallway/commands', { method: 'POST', headers: json, body: JSON.stringify({ type: 'set_camera', camera: null }) })

    // The address left out keeps the saved one.
    expect((await send('PUT', '/api/settings/cameras/door', { name: 'Door', kind: 'page' })).status).toBe(200)
    expect((await features()).cameras[0]).toMatchObject({ name: 'Door', kind: 'page', where: 'go2rtc.local:1984/api/stream.mp4' })
  })

  it('adds a trigger that shows the camera, and refuses to remove the camera while it does', async () => {
    const bad = await send('POST', '/api/settings/triggers', { id: 'ring', when: { entity_id: 'binary_sensor.doorbell' }, actions: [{ type: 'set_camera', camera: 'garage' }] })
    expect(refusal(bad).fields).toEqual({ 'actions[0].camera': 'unknown camera "garage" (must be the id of an entry in cameras)' })

    const added = await send('POST', '/api/settings/triggers', { id: 'ring', when: { entity_id: 'binary_sensor.doorbell', to: 'on' }, actions: [{ type: 'set_camera', camera: 'door' }] })
    expect(added.status).toBe(201)
    expect((await features()).triggers).toEqual([{ id: 'ring', when: { entity_id: ['binary_sensor.doorbell'], to: ['on'] }, actions: [{ type: 'set_camera', camera: 'door', seconds: 60, wake: true }] }])

    const blocked = await send('DELETE', '/api/settings/cameras/door')
    expect(blocked.status).toBe(400)
    expect(refusal(blocked).problems).toEqual(['Door is still shown by the trigger ring'])

    expect((await send('DELETE', '/api/settings/triggers/ring')).status).toBe(200)
    expect((await send('DELETE', '/api/settings/cameras/door')).data).toMatchObject({ cameras: [], triggers: [] })
    expect((await send('DELETE', '/api/settings/triggers/ring')).status).toBe(404)
  })

  it('saves a new time zone, which the walls get at once', async () => {
    const wall = connect('display=hallway&role=display')
    await wall.opened
    await wall.next(message => message.type === 'settings.updated')
    const before = wall.messages.length

    const wrong = await send('PUT', '/api/settings/general', { timezone: 'Mars/Olympus', sync: { months_back: 6, months_ahead: 6 } })
    expect(refusal(wrong).fields).toEqual({ timezone: 'must be an IANA time zone such as "Europe/London"' })

    const saved = await send('PUT', '/api/settings/general', { timezone: 'America/New_York', sync: { months_back: 6, months_ahead: 18 } })
    expect(saved.data).toMatchObject({ timezone: 'America/New_York', sync: { months_back: 6, months_ahead: 18 } })
    const told = await wall.next(message => message.type === 'settings.updated' && message.settings.timezone === 'America/New_York', before)
    expect(told).toMatchObject({ display_id: 'hallway' })
    wall.socket.close()

    const [hallway] = await $fetch<DisplaySettings[]>('/api/displays')
    expect(hallway!.timezone).toBe('America/New_York')
  })

  it('saves the button and the brightness curve', async () => {
    expect((await send('PUT', '/api/settings/button', { single: 'toggle_screen', double: 'none', long: 'ha' })).data).toMatchObject({ button: { single: 'toggle_screen', double: 'none', long: 'ha' } })

    const flat = await send('PUT', '/api/settings/brightness-curve', { curve: [{ lux: 10, brightness: 50 }] })
    expect(refusal(flat).fields).toEqual({ curve: 'must have at least two points (a lux and a brightness each)' })
    const curve = [{ lux: 0, brightness: 20 }, { lux: 500, brightness: 100 }]
    expect((await send('PUT', '/api/settings/brightness-curve', { curve })).data as unknown as BehaviourSettings).toMatchObject({ brightness_curve: curve })
  })

  it('lists the camera and trigger kinds for agents', async () => {
    const schema = await $fetch<{ properties: Record<string, unknown> }>('/api/schemas/trigger')
    expect(Object.keys(schema.properties)).toEqual(['when', 'displays', 'actions'])
    expect(Object.keys((await $fetch<{ properties: Record<string, unknown> }>('/api/schemas/camera')).properties)).toEqual(['name', 'url', 'kind'])
  })
})
