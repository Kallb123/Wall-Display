import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, setup } from '@nuxt/test-utils/e2e'
import type { DisplayState } from '../../shared/display'
import { builtApp } from '../helpers/builtApp'

// An mqtt block is in the config but nothing listens at its address: the app
// has to boot, serve and take commands as if MQTT were off.
describe('the app with an MQTT broker that is not there', async () => {
  const appDir = fileURLToPath(new URL('../..', import.meta.url))
  const dir = mkdtempSync(join(tmpdir(), 'wallcal-e2e-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  // A port that was free a moment ago, and has nothing on it now.
  const server = createServer()
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  await new Promise<void>(resolve => server.close(() => resolve()))

  // The dev config, with its fixtures by absolute path (it is read from another folder here).
  const configFile = join(dir, 'config.yaml')
  const config = readFileSync(join(appDir, 'config.dev.yaml'), 'utf8').replaceAll('file:./', `file:${appDir}/`)
  writeFileSync(configFile, `${config}\nmqtt:\n  url: mqtt://127.0.0.1:${port}\n`)

  await setup({
    ...builtApp,
    env: {
      WALLCAL_CONFIG_FILE: configFile,
      WALLCAL_DATA_DIR: join(dir, 'data'),
    },
  })

  it('serves /api/health', async () => {
    expect(await $fetch<{ status: string }>('/api/health')).toMatchObject({ status: 'ok' })
  })

  it('accepts a command and answers with the new state', async () => {
    const state = await $fetch<DisplayState>('/api/displays/hallway/commands', { method: 'POST', body: { type: 'set_view', view: 'agenda' } })

    expect(state.view).toBe('agenda')
  })

  it('knows nothing about presence, and says so', async () => {
    expect(await $fetch('/api/displays/hallway/presence')).toEqual({ present: null, camera: null, detail: null })
    await expect($fetch('/api/displays/garage/presence')).rejects.toMatchObject({ statusCode: 404 })
  })

  it('refuses to switch the presence camera, as there is no connection to send it on', async () => {
    await expect($fetch('/api/displays/hallway/commands', { method: 'POST', body: { type: 'set_presence_camera', on: false } }))
      .rejects.toMatchObject({ statusCode: 409, data: { message: 'MQTT isn\'t connected, so the camera can\'t be switched' } })
  })

  it('refuses to ask the Pi for its console, as there is no connection to send it on', async () => {
    await expect($fetch('/api/displays/hallway/commands', { method: 'POST', body: { type: 'set_kiosk', mode: 'console' } }))
      .rejects.toMatchObject({ statusCode: 409, data: { message: 'MQTT isn\'t connected, so the Pi can\'t be asked for the console' } })
  })

  it('refuses to show the wall, as there is no connection to send it on', async () => {
    await expect($fetch('/api/displays/hallway/commands', { method: 'POST', body: { type: 'show_wall' } }))
      .rejects.toMatchObject({ statusCode: 409, data: { message: 'MQTT isn\'t connected, so the monitor can\'t be switched to the wall' } })
  })

  it('does not take the monitor_input command, which is for the MQTT bridge', async () => {
    await expect($fetch('/api/displays/hallway/commands', { method: 'POST', body: { type: 'monitor_input', input: 'other' } }))
      .rejects.toMatchObject({ statusCode: 400 })
  })
})
