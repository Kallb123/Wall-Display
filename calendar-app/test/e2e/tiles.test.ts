import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, fetch, setup, url } from '@nuxt/test-utils/e2e'
import type { ServerMessage } from '../../shared/display'
import type { CustomLayout } from '../../shared/layouts'
import { PIN_HEADER } from '../../shared/remote'
import type { SavedTile, TileCheck, TilesResponse } from '../../shared/tiles'
import { builtApp } from '../helpers/builtApp'

// The tiles API (issue 73), on the dev config with a second display, a stub
// Home Assistant and `remote.pin` set: the writes need the PIN, and the tests
// send it. Each change reaches the displays it shows on. The tests build on
// each other, in order.
describe('Home Assistant tiles', async () => {
  const appDir = fileURLToPath(new URL('../..', import.meta.url))
  const dir = mkdtempSync(join(tmpdir(), 'wallcal-e2e-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  // A Home Assistant with a sensor and a media player whose picture address carries a token.
  const token = 'ha-e2e-token-tiles-0123456789'
  const pictureToken = 'picture-token-abcdef0123'
  const states: Record<string, unknown> = {
    'sensor.outside': { entity_id: 'sensor.outside', state: '4.27', attributes: { unit_of_measurement: '°C', friendly_name: 'Outside', device_class: 'temperature' } },
    'timer.washing': { entity_id: 'timer.washing', state: 'active', attributes: { friendly_name: 'Washing', duration: '1:30:00', finishes_at: '2026-12-15T12:42:00+00:00' } },
    'media_player.kitchen': { entity_id: 'media_player.kitchen', state: 'playing', attributes: { friendly_name: 'Kitchen', media_title: 'Song', entity_picture: `/api/media_player_proxy/media_player.kitchen?token=${pictureToken}`, group_members: ['a'] } },
  }
  const homeAssistant = createServer((request, response) => {
    const entityId = decodeURIComponent(request.url?.match(/^\/api\/states\/(.+)$/)?.[1] ?? '')
    if (request.headers.authorization !== `Bearer ${token}`) response.writeHead(401).end()
    else if (request.method === 'GET' && states[entityId]) response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(states[entityId]))
    else response.writeHead(404).end()
  })
  await new Promise<void>(resolve => homeAssistant.listen(0, '127.0.0.1', resolve))
  afterAll(async () => {
    homeAssistant.closeAllConnections()
    await new Promise(resolve => homeAssistant.close(resolve))
  })
  const haPort = (homeAssistant.address() as AddressInfo).port

  const dev = readFileSync(join(appDir, 'config.dev.yaml'), 'utf8')
    .replaceAll('file:./', `file:${appDir}/`)
    .replace('    theme: light\n', '    theme: light\n  - id: kitchen\n    name: Kitchen\n')
  const configFile = join(dir, 'config.yaml')
  writeFileSync(configFile, `${dev}\nremote:\n  pin: "2468"\nhomeassistant:\n  url: http://127.0.0.1:${haPort}\n  token: ${token}\n`)

  await setup({
    ...builtApp,
    env: {
      WALLCAL_CONFIG_FILE: configFile,
      WALLCAL_DATA_DIR: join(dir, 'data'),
    },
  })

  const reason = (statusCode: number, message: string) => ({ statusCode, data: { message: expect.stringContaining(message) } })
  const right = { [PIN_HEADER]: '2468' }

  const send = <T>(method: string, path: string, body?: unknown, headers: Record<string, string> = right) =>
    $fetch<T>(path, { method: method as 'POST', body: body as Record<string, unknown>, headers })
  const list = () => $fetch<TilesResponse>('/api/tiles')

  /** A display socket that collects what the server sends. */
  function connect(displayId: string) {
    const socket = new WebSocket(url(`/_ws?display=${displayId}&role=display`).replace(/^http/, 'ws'))
    const messages: ServerMessage[] = []
    socket.addEventListener('message', (event) => {
      messages.push(JSON.parse(String(event.data)) as ServerMessage)
    })
    const opened = new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve())
      socket.addEventListener('error', () => reject(new Error('the socket did not open')))
    })
    /** The tiles this display was last sent. */
    const tiles = () => messages.filter((message): message is Extract<ServerMessage, { type: 'tiles.updated' }> => message.type === 'tiles.updated').at(-1)?.tiles
    return { socket, opened, tiles }
  }

  // Opened in the first test: the server only starts once `setup` has run.
  let hallway: ReturnType<typeof connect>
  let kitchen: ReturnType<typeof connect>
  afterAll(() => {
    hallway?.socket.close()
    kitchen?.socket.close()
  })

  it('GET /api/tiles is empty to begin with, open without the PIN, and says Home Assistant is set up', async () => {
    hallway = connect('hallway')
    kitchen = connect('kitchen')
    expect(await list()).toEqual({ tiles: [], readings: {}, chosen_by: {}, homeassistant: true, displays: [{ id: 'hallway', name: 'Hallway' }, { id: 'kitchen', name: 'Kitchen' }] })
  })

  it('needs the PIN for every write, and to check an entity', async () => {
    await expect(send('POST', '/api/tiles', { label: 'Outside', entity_id: 'sensor.outside' }, {})).rejects.toMatchObject({ statusCode: 401 })
    await expect(send('PUT', '/api/tiles', { ids: [] }, {})).rejects.toMatchObject({ statusCode: 401 })
    await expect(send('PUT', '/api/tiles/outside', { label: 'Outside', entity_id: 'sensor.outside' }, {})).rejects.toMatchObject({ statusCode: 401 })
    await expect(send('DELETE', '/api/tiles/outside', undefined, {})).rejects.toMatchObject({ statusCode: 401 })
    await expect(send('POST', '/api/tiles/check', { entity_id: 'sensor.outside' }, {})).rejects.toMatchObject({ statusCode: 401 })
  })

  it('POST /api/tiles answers 201 with the new tile, and every display draws it with its reading', async () => {
    await Promise.all([hallway.opened, kitchen.opened])
    const response = await fetch('/api/tiles', {
      method: 'POST',
      body: JSON.stringify({ label: 'Outside', entity_id: 'sensor.outside', icon: 'thermometer', colour: '#C67139', decimals: 1, conditions: [{ type: 'numeric', below: 10 }] }),
      headers: { ...right, 'content-type': 'application/json' },
    })
    const created = await response.json() as SavedTile

    expect(response.status).toBe(201)
    expect(created).toMatchObject({ id: 'outside', label: 'Outside', displays: null, conditions: [{ type: 'numeric', below: 10 }] })
    expect((await list()).tiles).toEqual([created])
    for (const display of [hallway, kitchen]) {
      await expect.poll(() => display.tiles()?.readings['sensor.outside']?.state, { timeout: 10_000 }).toBe('4.27')
      expect(display.tiles()!.tiles).toEqual([{ id: 'outside', label: 'Outside', entity_id: 'sensor.outside', icon: 'thermometer', colour: '#C67139', decimals: 1, conditions: [{ type: 'numeric', below: 10 }] }])
    }
    // The list has the reading too, for the tab's previews.
    expect((await list()).readings).toEqual({ 'sensor.outside': { state: '4.27', unit: '°C', attributes: {}, stale: false } })
  })

  it('refuses a bad tile with a 400 that names the field', async () => {
    const tile = { label: 'Bad', entity_id: 'sensor.outside' }
    await expect(send('POST', '/api/tiles', { ...tile, entity_id: 'outside' })).rejects.toMatchObject(reason(400, 'entity_id must be an entity id'))
    await expect(send('POST', '/api/tiles', { ...tile, colour: 'red' })).rejects.toMatchObject(reason(400, 'colour must be a colour'))
    await expect(send('POST', '/api/tiles', { ...tile, conditions: [{ type: 'numeric' }] })).rejects.toMatchObject(reason(400, 'conditions.0 must have "above" or "below"'))
    await expect(send('POST', '/api/tiles', { ...tile, colur: '#000000' })).rejects.toMatchObject(reason(400, 'colur is not a field of a tile'))
    await expect(send('POST', '/api/tiles', { ...tile, displays: ['garage'] })).rejects.toMatchObject(reason(400, 'unknown display "garage"'))
    expect((await list()).tiles.map(t => t.id)).toEqual(['outside'])
  })

  it('PUT /api/tiles/:id replaces a tile, and a display it no longer shows on stops drawing it', async () => {
    await send('POST', '/api/tiles', { label: 'Now playing', entity_id: 'media_player.kitchen', attribute: 'media_title', icon: '🎵' })
    const updated = await send<SavedTile>('PUT', '/api/tiles/now-playing', { label: 'Now playing', entity_id: 'media_player.kitchen', attribute: 'media_title', displays: ['kitchen'] })

    expect(updated).toMatchObject({ id: 'now-playing', displays: ['kitchen'] })
    expect(updated).not.toHaveProperty('icon')
    await expect.poll(() => kitchen.tiles()?.readings['media_player.kitchen'], { timeout: 10_000 }).toEqual({ state: 'playing', unit: null, attributes: { media_title: 'Song' }, stale: false })
    expect(kitchen.tiles()!.tiles.map(t => t.id)).toEqual(['outside', 'now-playing'])
    await expect.poll(() => hallway.tiles()?.tiles.map(t => t.id), { timeout: 10_000 }).toEqual(['outside'])
    expect(hallway.tiles()!.readings).not.toHaveProperty('media_player.kitchen')

    await expect(send('PUT', '/api/tiles/nope', { label: 'Nope', entity_id: 'sensor.nope' })).rejects.toMatchObject(reason(404, 'Unknown tile "nope"'))
  })

  it('PUT /api/tiles reorders them, and refuses an order that leaves one out', async () => {
    const reordered = await send<SavedTile[]>('PUT', '/api/tiles', { ids: ['now-playing', 'outside'] })
    expect(reordered.map(t => t.id)).toEqual(['now-playing', 'outside'])
    await expect.poll(() => kitchen.tiles()?.tiles.map(t => t.id), { timeout: 10_000 }).toEqual(['now-playing', 'outside'])

    await expect(send('PUT', '/api/tiles', { ids: ['outside'] })).rejects.toMatchObject(reason(400, 'must name every tile'))
    await expect(send('PUT', '/api/tiles', { ids: ['outside', 'garage'] })).rejects.toMatchObject(reason(400, 'Unknown tile "garage"'))
  })

  it('POST /api/tiles/check reads an entity now, with its attributes\' names but no values', async () => {
    const check = await send<TileCheck>('POST', '/api/tiles/check', { entity_id: 'media_player.kitchen', attribute: 'media_title' })
    expect(check).toEqual({
      entity_id: 'media_player.kitchen',
      name: 'Kitchen',
      reading: { state: 'playing', unit: null, attributes: { media_title: 'Song' }, stale: false },
      attributes: ['media_title'],
    })
    expect((await send<TileCheck>('POST', '/api/tiles/check', { entity_id: 'sensor.outside' })).reading).toEqual({ state: '4.27', unit: '°C', attributes: {}, stale: false })

    // A timer's end comes without being asked for, so the preview can count down to it.
    expect((await send<TileCheck>('POST', '/api/tiles/check', { entity_id: 'timer.washing' })).reading.attributes).toEqual({ finishes_at: '2026-12-15T12:42:00+00:00' })

    await expect(send('POST', '/api/tiles/check', { entity_id: 'sensor.nope' })).rejects.toMatchObject(reason(502, 'Home Assistant has no entity "sensor.nope"'))
    await expect(send('POST', '/api/tiles/check', { entity_id: 'media_player.kitchen', attribute: 'entity_picture' })).rejects.toMatchObject(reason(400, 'can\'t be shown on a tile'))
  })

  it('never answers with the Home Assistant token, its address or a picture token', async () => {
    const answers = [
      await (await fetch('/api/tiles')).text(),
      await (await fetch('/api/tiles/check', { method: 'POST', body: JSON.stringify({ entity_id: 'media_player.kitchen' }), headers: { ...right, 'content-type': 'application/json' } })).text(),
      await (await fetch('/api/tiles/check', { method: 'POST', body: JSON.stringify({ entity_id: 'sensor.nope' }), headers: { ...right, 'content-type': 'application/json' } })).text(),
      JSON.stringify(kitchen.tiles()),
    ]
    for (const text of answers) {
      for (const secret of [token, pictureToken, `127.0.0.1:${haPort}`]) expect(text).not.toContain(secret)
    }
  })

  const tilesLayout = (name: string, tileIds?: string[], look: Record<string, unknown> = {}) => {
    const arrangement = { rows: [{ size: 1, panes: [{ component: 'tiles', size: 1 }] }] }
    const tiles = { ...(tileIds && { tile_ids: tileIds }), ...look }
    return { name, landscape: arrangement, portrait: arrangement, options: Object.keys(tiles).length > 0 ? { tiles } : {} }
  }
  // The Wall layout draws its tiles at L, the outside temperature at XL and what is playing faded.
  const wallLook = { tile_size: 'l', tile_styles: { 'outside': { size: 'xl' }, 'now-playing': { foreground_opacity: 50 } } }

  it('lets a layout\'s Tiles pane choose tiles, but only ones there are', async () => {
    const wall = await send<CustomLayout>('POST', '/api/layouts', tilesLayout('Wall', ['outside', 'now-playing'], wallLook))
    expect(wall.options).toEqual({ tiles: { tile_ids: ['outside', 'now-playing'], ...wallLook } })
    await send('POST', '/api/layouts', tilesLayout('Only outside', ['outside']))

    expect((await list()).chosen_by).toEqual({ 'outside': ['Only outside', 'Wall'], 'now-playing': ['Wall'] })
    await expect(send('POST', '/api/layouts', tilesLayout('Garage', ['garage']))).rejects.toMatchObject(reason(400, 'unknown tile "garage"'))
    await expect(send('POST', '/api/layouts', tilesLayout('Empty', []))).rejects.toMatchObject(reason(400, 'must choose at least one tile'))
    await expect(send('POST', '/api/layouts', tilesLayout('Shed', undefined, { tile_styles: { shed: { size: 's' } } }))).rejects.toMatchObject(reason(400, 'options.tiles.tile_styles: unknown tile "shed"'))
    await expect(send('POST', '/api/layouts', tilesLayout('Faint', undefined, { background_opacity: 150 }))).rejects.toMatchObject(reason(400, 'must be from 0 to 100'))
  })

  it('refuses to delete the only tile a layout chose, and names the layout', async () => {
    await expect(send('DELETE', '/api/tiles/outside')).rejects.toMatchObject(reason(409, 'the only tile layout "Only outside" shows'))
    expect((await list()).tiles.map(t => t.id)).toContain('outside')
    await send('PUT', '/api/layouts/only-outside', tilesLayout('Only outside', ['now-playing']))
  })

  it('DELETE /api/tiles/:id answers 204, and the displays stop drawing it', async () => {
    expect((await fetch('/api/tiles/outside', { method: 'DELETE', headers: right })).status).toBe(204)
    expect((await list()).tiles.map(t => t.id)).toEqual(['now-playing'])
    // It is taken out of the choice and the styles of the layout that picked it with another.
    const layouts = await $fetch<CustomLayout[]>('/api/layouts')
    expect(layouts.find(layout => layout.name === 'Wall')!.options).toEqual({ tiles: { 'tile_ids': ['now-playing'], 'tile_size': 'l', 'tile_styles': { 'now-playing': { foreground_opacity: 50 } } } })
    expect((await list()).chosen_by).toEqual({ 'now-playing': ['Only outside', 'Wall'] })
    await expect.poll(() => hallway.tiles(), { timeout: 10_000 }).toEqual({ tiles: [], readings: {} })
    expect((await fetch('/api/tiles/outside', { method: 'DELETE', headers: right })).status).toBe(404)
  })
})
