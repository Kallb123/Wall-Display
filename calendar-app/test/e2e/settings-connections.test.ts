import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, fetch, setup } from '@nuxt/test-utils/e2e'
import { PIN_HEADER } from '../../shared/remote'
import type { ConnectionSettings, ConnectionsRefusal } from '../../shared/settings'
import { builtApp } from '../helpers/builtApp'

// The System and Home Assistant tabs' connection settings (issue 207): Home Assistant, MQTT and the
// PIN, saved into the config in the database. Home Assistant and the broker
// here are not there: the saves only need to be checked and kept.
const appDir = fileURLToPath(new URL('../..', import.meta.url))

describe('the connection settings API', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wallcal-e2e-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const TOKEN = 'ha-token-SECRET-0123456789abcdef'
  const NEW_TOKEN = 'ha-token-SECRET-replacement'
  const USERNAME = 'mqtt-user-SECRET'
  const PASSWORD = 'mqtt-password-SECRET'
  const PIN = '86427531'
  const NEW_PIN = '1357902468'
  const secrets = [TOKEN, NEW_TOKEN, USERNAME, PASSWORD, PIN, NEW_PIN, 'user:pw']
  const header = (pin: string) => ({ [PIN_HEADER]: pin })
  const json = { 'content-type': 'application/json' }

  const configFile = join(dir, 'config.yaml')
  // Weather reads Home Assistant, so Home Assistant can't be turned off here.
  const dev = readFileSync(join(appDir, 'config.dev.yaml'), 'utf8').replaceAll('file:./', `file:${appDir}/`)
  writeFileSync(configFile, `${dev}\nhomeassistant:\n  url: http://user:pw@127.0.0.1:9/ha?x=1\n  token: ${TOKEN}\nweather:\n  entity_id: weather.home\n`)

  await setup({ ...builtApp, env: { WALLCAL_CONFIG_FILE: configFile, WALLCAL_DATA_DIR: join(dir, 'data') } })

  /** A write as a raw request, to see its status and text. */
  async function send(method: string, path: string, body?: unknown, pin?: string) {
    const response = await fetch(path, { method, headers: { ...json, ...(pin ? header(pin) : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
    const text = await response.text()
    for (const secret of secrets) expect(text, `${method} ${path} holds ${secret}`).not.toContain(secret)
    return { status: response.status, text, data: text ? JSON.parse(text) as Record<string, unknown> : {} }
  }
  const refusal = (answer: { data: Record<string, unknown> }) => answer.data.data as ConnectionsRefusal

  it('GET says what is saved, without the address\'s credentials or any secret', async () => {
    const answer = await send('GET', '/api/settings/connection-settings')

    expect(answer.status).toBe(200)
    expect(answer.data).toEqual({ homeassistant: { url: 'http://127.0.0.1:9/ha', token: 'saved' }, mqtt: null, pin: 'not_set' })
  })

  it('PUT /homeassistant replaces the token, and keeps the address\'s credentials when the shown address comes back', async () => {
    const answer = await send('PUT', '/api/settings/homeassistant', { url: 'http://127.0.0.1:9/ha', token: NEW_TOKEN })

    expect(answer.status).toBe(200)
    expect(answer.data).toEqual({ homeassistant: { url: 'http://127.0.0.1:9/ha', token: 'saved' }, mqtt: null, pin: 'not_set' })
    expect(await $fetch<ConnectionSettings>('/api/settings/connection-settings')).toEqual(answer.data)
  })

  it('PUT /homeassistant refuses a body that is wrong by field, and saves nothing', async () => {
    const answer = await send('PUT', '/api/settings/homeassistant', { url: 'ftp://nope', token: 5, extra: true })

    expect(answer.status).toBe(400)
    expect(refusal(answer)).toEqual({ fields: { token: 'must be text', extra: 'is not a setting here' }, problems: [] })

    const badUrl = await send('PUT', '/api/settings/homeassistant', { url: 'ftp://nope' })
    expect(badUrl.status).toBe(400)
    expect(refusal(badUrl).fields.url).toContain('http')
    expect((await $fetch<ConnectionSettings>('/api/settings/connection-settings')).homeassistant!.url).toBe('http://127.0.0.1:9/ha')
  })

  it('DELETE /homeassistant is refused while the weather reads it', async () => {
    const answer = await send('DELETE', '/api/settings/homeassistant')

    expect(answer.status).toBe(400)
    expect(refusal(answer).fields).toEqual({})
    expect(refusal(answer).problems).toEqual([expect.stringContaining('weather')])
    expect((await $fetch<ConnectionSettings>('/api/settings/connection-settings')).homeassistant).not.toBeNull()
  })

  it('PUT /mqtt turns MQTT on with a username and password, then clears both', async () => {
    const on = await send('PUT', '/api/settings/mqtt', { url: 'mqtt://127.0.0.1:9', username: USERNAME, password: PASSWORD, discovery: false })
    expect(on.status).toBe(200)
    expect(on.data.mqtt).toEqual({ url: 'mqtt://127.0.0.1:9', username: 'saved', password: 'saved', client_id: 'wallcal', discovery: false, discovery_prefix: 'homeassistant' })

    // Left out keeps them.
    const kept = await send('PUT', '/api/settings/mqtt', { url: 'mqtt://127.0.0.1:9', client_id: 'wall' })
    expect(kept.data.mqtt).toMatchObject({ username: 'saved', password: 'saved', client_id: 'wall', discovery: false })

    const cleared = await send('PUT', '/api/settings/mqtt', { url: 'mqtt://127.0.0.1:9', username: null, password: null })
    expect(cleared.status).toBe(200)
    expect(cleared.data.mqtt).toMatchObject({ username: 'not_set', password: 'not_set' })
  })

  it('PUT /mqtt names the field that is wrong', async () => {
    const noUser = await send('PUT', '/api/settings/mqtt', { url: 'mqtt://127.0.0.1:9', password: PASSWORD })
    expect(noUser.status).toBe(400)
    expect(refusal(noUser).fields.password).toContain('username')

    const badUrl = await send('PUT', '/api/settings/mqtt', { url: 'http://nope', discovery_prefix: 'a/#' })
    expect(refusal(badUrl).fields).toMatchObject({ url: expect.stringContaining('mqtt'), discovery_prefix: expect.any(String) })
  })

  it('DELETE /mqtt turns MQTT off', async () => {
    const answer = await send('DELETE', '/api/settings/mqtt')

    expect(answer.status).toBe(200)
    expect(answer.data.mqtt).toBeNull()
  })

  it('sets a PIN without one, then asks for it, changes it, and turns it off', async () => {
    const set = await send('PUT', '/api/settings/pin', { pin: PIN })
    expect(set.status).toBe(200)
    expect(set.data.pin).toBe('saved')

    expect((await send('PUT', '/api/settings/pin', { pin: NEW_PIN })).status).toBe(401)
    expect((await send('PUT', '/api/settings/pin', { pin: NEW_PIN }, '00000000')).status).toBe(401)
    expect((await send('DELETE', '/api/settings/mqtt')).status).toBe(401)

    const refused = await send('PUT', '/api/settings/pin', { pin: 'abc' }, PIN)
    expect(refused.status).toBe(400)
    expect(refusal(refused).fields).toEqual({ pin: 'must be 4 to 12 digits' })

    const changed = await send('PUT', '/api/settings/pin', { pin: NEW_PIN }, PIN)
    expect(changed.status).toBe(200)
    // The next request needs the new one.
    expect((await send('PUT', '/api/settings/pin', { pin: null }, PIN)).status).toBe(401)

    const off = await send('PUT', '/api/settings/pin', { pin: null }, NEW_PIN)
    expect(off.status).toBe(200)
    expect(off.data.pin).toBe('not_set')
    expect((await send('PUT', '/api/settings/pin', { pin: PIN })).status).toBe(200)
  })
})
