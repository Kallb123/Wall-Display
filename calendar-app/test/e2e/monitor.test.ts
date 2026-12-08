import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, setup } from '@nuxt/test-utils/e2e'
import type { DisplayState } from '../../shared/display'
import type { DisplayStatus } from '../../shared/settings'
import { builtApp } from '../helpers/builtApp'

// A display with a `monitor` block and no MQTT: Home Assistant switches the
// monitor, so the commands that would need the Pi agent work without a broker.
describe('the monitor through Home Assistant', async () => {
  const appDir = fileURLToPath(new URL('../..', import.meta.url))
  const dir = mkdtempSync(join(tmpdir(), 'wallcal-e2e-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  // A Home Assistant with one media player that wants its token, and records the service calls it gets.
  const token = 'ha-e2e-token-0123456789abcdef'
  let monitor = { state: 'on', attributes: { source: 'TV', app_name: 'YouTube' } as Record<string, unknown> }
  const calls: { path: string, body: unknown }[] = []
  const homeAssistant = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => { body += String(chunk) })
    request.on('end', () => {
      if (request.headers.authorization !== `Bearer ${token}`) {
        response.writeHead(401).end()
      } else if (request.method === 'GET' && request.url === '/api/states/media_player.hall_monitor') {
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ entity_id: 'media_player.hall_monitor', ...monitor }))
      } else if (request.method === 'POST' && request.url?.startsWith('/api/services/media_player/')) {
        const parsed = JSON.parse(body) as { source?: string }
        calls.push({ path: request.url, body: parsed })
        if (request.url.endsWith('/select_source')) monitor = { state: 'on', attributes: { source: parsed.source } }
        if (request.url.endsWith('/turn_off')) monitor = { state: 'off', attributes: {} }
        response.writeHead(200, { 'Content-Type': 'application/json' }).end('[]')
      } else {
        response.writeHead(404).end()
      }
    })
  })
  await new Promise<void>(resolve => homeAssistant.listen(0, '127.0.0.1', resolve))
  afterAll(async () => {
    homeAssistant.closeAllConnections()
    await new Promise(resolve => homeAssistant.close(resolve))
  })
  const haPort = (homeAssistant.address() as AddressInfo).port

  const devConfig = readFileSync(join(appDir, 'config.dev.yaml'), 'utf8')
    .replaceAll('file:./', `file:${appDir}/`)
    .replace(/(displays:\n\s+- id: hallway\n)/, '$1    monitor:\n      entity_id: media_player.hall_monitor\n      wall_source: HDMI\n      power: true\n')
  const configFile = join(dir, 'config.yaml')
  writeFileSync(configFile, `${devConfig}\nhomeassistant:\n  url: http://127.0.0.1:${haPort}\n  token: ${token}\n`)

  await setup({
    ...builtApp,
    env: {
      WALLCAL_CONFIG_FILE: configFile,
      WALLCAL_DATA_DIR: join(dir, 'data'),
    },
  })

  const command = (body: unknown) => $fetch<DisplayState>('/api/displays/hallway/commands', { method: 'POST', body: body as Record<string, unknown> })
  const state = () => $fetch<DisplayState>('/api/displays/hallway/state')

  it('shows what the monitor shows as monitor_input, once it has read it', async () => {
    await expect.poll(async () => (await state()).monitor_input, { timeout: 30_000, interval: 500 }).toBe('other')
    expect((await state()).monitor_app).toBe('YouTube')
  })

  it('takes show_wall with no MQTT, and selects the wall source on the monitor', async () => {
    const answered = await command({ type: 'show_wall' })

    expect(answered.screen).toBe('on')
    await expect.poll(() => calls.map(call => call.path), { timeout: 10_000 }).toContain('/api/services/media_player/select_source')
    expect(calls.find(call => call.path.endsWith('/select_source'))!.body).toEqual({ entity_id: 'media_player.hall_monitor', source: 'HDMI' })
    await expect.poll(async () => (await state()).monitor_input, { timeout: 10_000 }).toBe('wall')
  })

  it('turns the monitor off when the screen goes off', async () => {
    await command({ type: 'set_screen', screen: 'off' })

    await expect.poll(() => calls.map(call => call.path), { timeout: 10_000 }).toContain('/api/services/media_player/turn_off')
  })

  it('shows the monitor block on the settings page\'s displays, with no URL or token', async () => {
    const displays = await $fetch<DisplayStatus[]>('/api/settings/displays')

    expect(displays[0]!.monitor).toEqual({ entity_id: 'media_player.hall_monitor', wall_source: 'HDMI', power: true, track_input: true, last_error: null })
    const text = JSON.stringify(displays)
    expect(text).not.toContain(token)
    expect(text).not.toContain(String(haPort))
  })
})
