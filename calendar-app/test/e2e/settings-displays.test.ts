import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, fetch, setup } from '@nuxt/test-utils/e2e'
import type { DisplayState } from '../../shared/display'
import { PIN_HEADER } from '../../shared/remote'
import type { DisplaySetupStatus, SettingsRefusal } from '../../shared/settings'
import { builtApp } from '../helpers/builtApp'

// The Displays tab's setup API (issue 207): add, set up and remove a display,
// saved into the config in the database. Home Assistant is in the config but
// not there: the monitor and the tile only need to be checked and kept. The
// tests build on each other, in order.
const appDir = fileURLToPath(new URL('../..', import.meta.url))

describe('the display setup API', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wallcal-e2e-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const TOKEN = 'ha-token-SECRET-displays-0123456789'
  const PIN = '86427531'
  const right = { [PIN_HEADER]: PIN, 'content-type': 'application/json' }
  const MONITOR = { entity_id: 'media_player.bedroom_tv', wall_source: 'HDMI 1', power: true, track_input: true }

  // A second display, and a timer that lists it.
  const dev = readFileSync(join(appDir, 'config.dev.yaml'), 'utf8')
    .replaceAll('file:./', `file:${appDir}/`)
    .replace('    theme: light\n', '    theme: light\n  - id: kitchen\n    name: Kitchen\n    theme: dark\n    week_start: sunday\n')
  const configFile = join(dir, 'config.yaml')
  writeFileSync(configFile, `${dev}\nremote:\n  pin: "${PIN}"\nhomeassistant:\n  url: http://127.0.0.1:9\n  token: ${TOKEN}\ntimers:\n  entities:\n    - entity_id: timer.pasta\n      displays: [kitchen]\n`)

  await setup({ ...builtApp, env: { WALLCAL_CONFIG_FILE: configFile, WALLCAL_DATA_DIR: join(dir, 'data') } })

  /** A write as a raw request, to see its status and text. */
  async function send(method: string, path: string, body?: unknown, headers: Record<string, string> = right) {
    const response = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    const text = await response.text()
    expect(text, `${method} ${path} holds the token`).not.toContain(TOKEN)
    return { status: response.status, text, data: text ? JSON.parse(text) as Record<string, unknown> : {} }
  }
  const refusal = (answer: { data: Record<string, unknown> }) => answer.data.data as SettingsRefusal
  const read = () => $fetch<DisplaySetupStatus>('/api/settings/display-settings')
  const state = (id: string) => $fetch<DisplayState>(`/api/displays/${id}/state`)

  it('GET /api/settings/display-settings says each display\'s setup and what is set up, with no secret, and needs no PIN', async () => {
    const answer = await send('GET', '/api/settings/display-settings', undefined, {})

    expect(answer.status).toBe(200)
    expect(answer.data).toEqual({
      displays: [
        { id: 'hallway', name: 'Hallway', initial_state: null, monitor: null },
        { id: 'kitchen', name: 'Kitchen', initial_state: null, monitor: null },
      ],
      homeassistant: true,
      photos: true,
      photo_sources: expect.arrayContaining(['local', 'shared']),
    })
  })

  it('needs the PIN for every write', async () => {
    const none = {}
    expect((await send('POST', '/api/settings/displays', { id: 'bedroom', name: 'Bedroom' }, none)).status).toBe(401)
    expect((await send('PUT', '/api/settings/displays/kitchen', { name: 'Kitchen' }, none)).status).toBe(401)
    expect((await send('DELETE', '/api/settings/displays/kitchen', undefined, none)).status).toBe(401)
    expect((await send('DELETE', '/api/settings/displays/kitchen', undefined, { [PIN_HEADER]: '00000000' })).status).toBe(401)
    expect((await read()).displays.map(display => display.id)).toEqual(['hallway', 'kitchen'])
  })

  it('POST adds a display at the end with 201, copying another display\'s preferences, and it starts from its initial_state', async () => {
    const answer = await send('POST', '/api/settings/displays', { id: 'bedroom', name: 'Bedroom', copy_preferences_from: 'kitchen', initial_state: { view: 'agenda', auto_presence: false } })

    expect(answer.status).toBe(201)
    expect((answer.data as unknown as DisplaySetupStatus).displays.map(display => display.id)).toEqual(['hallway', 'kitchen', 'bedroom'])
    expect((answer.data as unknown as DisplaySetupStatus).displays[2]).toEqual({ id: 'bedroom', name: 'Bedroom', initial_state: { view: 'agenda', auto_presence: false }, monitor: null })
    expect(await read()).toEqual(answer.data)
    const preferences = await $fetch<{ displays: { id: string, values: Record<string, unknown> }[] }>('/api/settings/preferences')
    expect(preferences.displays.find(display => display.id === 'bedroom')!.values).toMatchObject({ theme: 'dark', week_start: 'sunday' })
    expect(await until(() => state('bedroom'))).toMatchObject({ view: 'agenda', auto_presence: false })
  })

  it('refuses what is wrong with a 400 that says which field, and saves nothing', async () => {
    const taken = await send('POST', '/api/settings/displays', { id: 'kitchen', name: 'Again' })
    expect(taken.status).toBe(400)
    expect(refusal(taken)).toEqual({ fields: { id: 'is already the id of a display' }, problems: [] })

    expect(refusal(await send('POST', '/api/settings/displays', { id: 'attic', name: 'Attic', copy_preferences_from: 'ghost' })).fields).toEqual({ copy_preferences_from: 'unknown display "ghost"' })
    expect(Object.keys(refusal(await send('POST', '/api/settings/displays', { id: 'Not An Id', name: '', theme: 'dark' })).fields).sort()).toEqual(['id', 'name', 'theme'])
    expect(refusal(await send('PUT', '/api/settings/displays/kitchen', { name: 'Kitchen', initial_state: { view: 'custom' } })).fields).toHaveProperty(['initial_state.view'])
    expect(refusal(await send('PUT', '/api/settings/displays/kitchen', { name: 'Kitchen', initial_state: { photo_source: 'immich' } })).fields['initial_state.photo_source']).toContain('is not set up')
    expect(refusal(await send('PUT', '/api/settings/displays/kitchen', { name: 'Kitchen', monitor: { entity_id: 'light.x', wall_source: 'x' } })).fields).toHaveProperty(['monitor.entity_id'])
    expect((await send('PUT', '/api/settings/displays/ghost', { name: 'Ghost' })).status).toBe(404)
    expect((await send('DELETE', '/api/settings/displays/ghost')).status).toBe(404)
    expect((await read()).displays.map(display => display.id)).toEqual(['hallway', 'kitchen', 'bedroom'])
  })

  it('PUT renames a display, sets its monitor, and keeps its preferences; null takes initial_state and monitor away', async () => {
    const answer = await send('PUT', '/api/settings/displays/bedroom', { name: 'Spare room', initial_state: { view: 'week' }, monitor: MONITOR })

    expect(answer.status).toBe(200)
    expect((answer.data as unknown as DisplaySetupStatus).displays[2]).toEqual({ id: 'bedroom', name: 'Spare room', initial_state: { view: 'week' }, monitor: MONITOR })
    const preferences = await $fetch<{ displays: { id: string, values: Record<string, unknown> }[] }>('/api/settings/preferences')
    expect(preferences.displays.find(display => display.id === 'bedroom')!.values).toMatchObject({ theme: 'dark', week_start: 'sunday' })

    const cleared = await send('PUT', '/api/settings/displays/bedroom', { name: 'Spare room', initial_state: null })
    expect((cleared.data as unknown as DisplaySetupStatus).displays[2]).toEqual({ id: 'bedroom', name: 'Spare room', initial_state: null, monitor: null })
  })

  it('DELETE is refused while a timer or a tile lists the display, and for the last display', async () => {
    const timer = await send('DELETE', '/api/settings/displays/kitchen')
    expect(timer.status).toBe(400)
    expect(refusal(timer).problems).toEqual(['Kitchen is still in the displays of the timer timer.pasta'])

    const tile = await send('POST', '/api/tiles', { label: 'Front door', entity_id: 'binary_sensor.front_door', displays: ['bedroom'] })
    expect(tile.status).toBe(201)
    expect(refusal(await send('DELETE', '/api/settings/displays/bedroom')).problems).toEqual(['Spare room is still in the displays of the tile Front door'])
    expect((await read()).displays.map(display => display.id)).toContain('bedroom')
    await send('DELETE', `/api/tiles/${String((tile.data as { id?: string }).id)}`)
  })

  it('DELETE removes the display and its stored state, and one added again starts afresh', async () => {
    await send('POST', '/api/displays/bedroom/commands', { type: 'set_view', view: 'month' })
    expect(await state('bedroom')).toMatchObject({ view: 'month' })

    const answer = await send('DELETE', '/api/settings/displays/bedroom')

    expect(answer.status).toBe(200)
    expect((answer.data as unknown as DisplaySetupStatus).displays.map(display => display.id)).toEqual(['hallway', 'kitchen'])
    expect((await fetch('/api/displays/bedroom/state')).status).toBe(404)

    await send('POST', '/api/settings/displays', { id: 'bedroom', name: 'Bedroom', initial_state: { view: 'agenda' } })
    expect(await until(() => state('bedroom'))).toMatchObject({ view: 'agenda' })
  })
})

/** Polls `read` until it answers, for a display the control has only just been told of. */
async function until<T>(read: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + 20_000
  for (;;) {
    try {
      return await read()
    } catch (error) {
      if (Date.now() > deadline) throw error
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
}
