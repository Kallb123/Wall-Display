import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, fetch, setup, url } from '@nuxt/test-utils/e2e'
import type { DisplaySettings, DisplayState, ServerMessage } from '../../shared/display'
import { APP_VERSION } from '../../shared/version'
import type { DisplayVersions } from '../../shared/version'
import { builtApp } from '../helpers/builtApp'

describe('two displays', async () => {
  const appDir = fileURLToPath(new URL('../..', import.meta.url))
  const dir = mkdtempSync(join(tmpdir(), 'wallcal-e2e-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  // The dev config's hallway display starts on the agenda with its presence policy off,
  // and a second, kitchen, has no initial_state.
  const devConfig = readFileSync(join(appDir, 'config.dev.yaml'), 'utf8')
    .replaceAll('file:./', `file:${appDir}/`)
    .replace(/(displays:\n\s+- id: hallway\n)/, '$1    initial_state: { view: agenda, auto_presence: false }\n')
    .replace(/(\n {4}theme: light\n)/, '$1  - id: kitchen\n    name: Kitchen\n    theme: dark\n')
  const configFile = join(dir, 'config.yaml')
  writeFileSync(configFile, devConfig)

  await setup({
    ...builtApp,
    env: {
      WALLCAL_CONFIG_FILE: configFile,
      WALLCAL_DATA_DIR: join(dir, 'data'),
    },
  })

  const state = (id: string) => $fetch<DisplayState>(`/api/displays/${id}/state`)
  const command = (id: string, body: unknown) => $fetch<DisplayState>(`/api/displays/${id}/commands`, { method: 'POST', body: body as Record<string, unknown> })

  function connect(query: string) {
    const socket = new WebSocket(url(`/_ws?${query}`).replace(/^http/, 'ws'))
    const messages: ServerMessage[] = []
    socket.addEventListener('message', (event) => { messages.push(JSON.parse(String(event.data)) as ServerMessage) })
    const opened = new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve())
      socket.addEventListener('error', () => reject(new Error('the socket did not open')))
    })
    return { socket, messages, opened }
  }
  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

  it('GET /api/displays lists both', async () => {
    const displays = await $fetch<DisplaySettings[]>('/api/displays')

    expect(displays.map(display => display.id)).toEqual(['hallway', 'kitchen'])
  })

  it('a display with an initial_state starts from it, and the other from the defaults', async () => {
    expect(await state('hallway')).toMatchObject({ view: 'agenda', last_calendar_view: 'agenda', auto_presence: false, auto_brightness: true })
    expect(await state('kitchen')).toMatchObject({ view: 'month', auto_presence: true, auto_brightness: true })
  })

  it('a command to one display leaves the other alone', async () => {
    await command('kitchen', { type: 'set_view', view: 'week' })
    expect(await state('kitchen')).toMatchObject({ view: 'week' })
    expect(await state('hallway')).toMatchObject({ view: 'agenda' })

    await command('hallway', { type: 'set_view', view: 'night' })
    expect(await state('hallway')).toMatchObject({ view: 'night', auto_presence: false })
    expect(await state('kitchen')).toMatchObject({ view: 'week' })
  })

  it('says which version the server and the connected walls are running', async () => {
    const versions = (id: string) => $fetch<DisplayVersions>(`/api/displays/${id}/versions`)
    const wall = connect('display=hallway&role=display&version=0.0.1')
    await wall.opened
    await sleep(300)

    expect(await versions('hallway')).toEqual({ server: APP_VERSION, wall: ['0.0.1'], agent: null })
    expect(await versions('kitchen')).toEqual({ server: APP_VERSION, wall: [], agent: null })
    await expect(versions('garage')).rejects.toMatchObject({ statusCode: 404 })

    wall.socket.close()
    await sleep(300)
    expect((await versions('hallway')).wall).toEqual([])
  })

  it('a state change is sent only to that display\'s sockets', async () => {
    const hallway = connect('display=hallway&role=display')
    const kitchen = connect('display=kitchen&role=display')
    await Promise.all([hallway.opened, kitchen.opened])
    await sleep(500)
    const [hallwaySeen, kitchenSeen] = [hallway.messages.length, kitchen.messages.length]

    await command('hallway', { type: 'set_view', view: 'week_parts' })
    await sleep(1000)

    const isUpdate = (message: ServerMessage) => message.type === 'state.updated' && message.state.view === 'week_parts'
    expect(hallway.messages.slice(hallwaySeen).some(isUpdate)).toBe(true)
    expect(kitchen.messages.slice(kitchenSeen).some(isUpdate)).toBe(false)
    hallway.socket.close()
    kitchen.socket.close()
  })

  it('an unknown display is a 404', async () => {
    expect((await fetch('/api/displays/attic/state')).status).toBe(404)
    expect((await fetch('/api/displays/attic/commands', { method: 'POST', body: JSON.stringify({ type: 'set_view', view: 'week' }), headers: { 'content-type': 'application/json' } })).status).toBe(404)
  })
})
