import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { $fetch, fetch, setup, url } from '@nuxt/test-utils/e2e'
import { PIN_HEADER } from '../../shared/remote'
import type { PreferencesStatus, SetupStatus } from '../../shared/settings'
import { builtApp } from '../helpers/builtApp'

// The config kept in the database (issue 207), across two starts of the app on
// the same data folder: the first copies config.yaml in, and the second uses
// what the database has, whatever the file says by then. The describes run in
// order, each with a server of its own.
const appDir = fileURLToPath(new URL('../..', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'wallcal-e2e-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const PIN = '2468'
const right = { [PIN_HEADER]: PIN }
const configFile = join(dir, 'config.yaml')
const dev = readFileSync(join(appDir, 'config.dev.yaml'), 'utf8').replaceAll('file:./', `file:${appDir}/`).replaceAll('path: ./test', `path: ${appDir}/test`)
// The PIN is a secret in secrets.yaml, so the copy has one to keep.
writeFileSync(configFile, `${dev}\nremote:\n  pin: !secret remote_pin\n`)
writeFileSync(join(dir, 'secrets.yaml'), `remote_pin: "${PIN}"\n`)

const env = { WALLCAL_CONFIG_FILE: configFile, WALLCAL_DATA_DIR: join(dir, 'data') }
/** Each server's address, to be sure the second describe has a server of its own. */
const servers: string[] = []

describe('the first start', async () => {
  await setup({ ...builtApp, env })

  it('copies config.yaml in, secrets and all', async () => {
    servers.push(url('/'))
    const setupStatus = await $fetch<SetupStatus>('/api/settings/setup')

    expect(setupStatus).toMatchObject({ timezone: 'Europe/London', remote_pin: true })
    await expect($fetch('/api/settings/preferences/displays/hallway', { method: 'PUT', body: { set: { theme: 'dark' } } })).rejects.toMatchObject({ statusCode: 401 })
  })

  it('saves a preference into the config', async () => {
    const status = await $fetch<PreferencesStatus>('/api/settings/preferences/displays/hallway', { method: 'PUT', headers: right, body: { set: { theme: 'dark', week_start: 'sunday' } } })

    expect(status.displays[0]!.values).toMatchObject({ theme: 'dark', week_start: 'sunday' })
  })
})

describe('a later start, after config.yaml has changed', async () => {
  // Before this describe's server starts: the file now says another time zone, and has no PIN at all.
  beforeAll(() => {
    writeFileSync(configFile, dev.replace('timezone: Europe/London', 'timezone: Asia/Tokyo'))
    rmSync(join(dir, 'secrets.yaml'))
  })
  await setup({ ...builtApp, env })

  it('keeps what was saved, and the config as it was copied, not the file', async () => {
    servers.push(url('/'))
    expect(servers[1]).not.toBe(servers[0])

    const status = await $fetch<PreferencesStatus>('/api/settings/preferences')
    expect(status.displays[0]!.values).toMatchObject({ theme: 'dark', week_start: 'sunday' })

    expect(await $fetch<SetupStatus>('/api/settings/setup')).toMatchObject({ timezone: 'Europe/London', remote_pin: true })
    // The PIN came with the copy, so the database still has it without secrets.yaml.
    expect((await fetch('/api/settings/preferences/displays/hallway', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ set: { theme: 'light' } }) })).status).toBe(401)
    expect((await fetch('/api/settings/preferences/displays/hallway', { method: 'PUT', headers: { ...right, 'content-type': 'application/json' }, body: JSON.stringify({ set: { theme: 'light' } }) })).status).toBe(200)
  })

  it('never sends a secret from the stored config', async () => {
    for (const path of ['/api/settings/setup', '/api/settings/preferences', '/api/settings/people', '/api/settings/connections', '/api/displays']) {
      const text = await (await fetch(path)).text()
      expect(text, path).not.toContain(PIN)
      expect(text, path).not.toContain('$secret')
    }
  })
})
