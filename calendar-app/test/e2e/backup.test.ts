import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strFromU8, unzipSync } from 'fflate'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, fetch, setup } from '@nuxt/test-utils/e2e'
import { backupManifestSchema } from '../../shared/backup'
import type { BackupManifest } from '../../shared/backup'
import { PIN_HEADER } from '../../shared/remote'
import { builtApp } from '../helpers/builtApp'

// The backup's download (issue 207): PIN-guarded, a zip whose manifest passes
// its own schema, with the secrets named and left out unless asked for.
const appDir = fileURLToPath(new URL('../..', import.meta.url))

describe('the backup export', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wallcal-e2e-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const TOKEN = 'ha-token-SECRET-backup-0123456789'
  const PIN = '24681357'
  const right = { [PIN_HEADER]: PIN, 'content-type': 'application/json' }

  const configFile = join(dir, 'config.yaml')
  const dev = readFileSync(join(appDir, 'config.dev.yaml'), 'utf8').replaceAll('file:./', `file:${appDir}/`)
  writeFileSync(configFile, `${dev}\nhomeassistant:\n  url: http://127.0.0.1:9\n  token: ${TOKEN}\nremote:\n  pin: "${PIN}"\n`)

  await setup({ ...builtApp, env: { WALLCAL_CONFIG_FILE: configFile, WALLCAL_DATA_DIR: join(dir, 'data') } })

  async function exported(body: unknown) {
    const response = await fetch('/api/settings/export', { method: 'POST', headers: right, body: JSON.stringify(body) })
    expect(response.status).toBe(200)
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()))
    return { response, files, manifest: backupManifestSchema.parse(JSON.parse(strFromU8(files['manifest.json']!))) as BackupManifest }
  }

  it('needs the PIN', async () => {
    expect((await fetch('/api/settings/export', { method: 'POST' })).status).toBe(401)
    expect((await fetch('/api/settings/export', { method: 'POST', headers: { [PIN_HEADER]: '11112222' } })).status).toBe(401)
  })

  it('downloads a zip of the config and the settings, with the secrets named and left out', async () => {
    await $fetch('/api/layouts', { method: 'POST', headers: right, body: { name: 'Frame', landscape: { rows: [{ size: 1, panes: [{ component: 'photo', size: 1 }] }] }, portrait: { rows: [{ size: 1, panes: [{ component: 'photo', size: 1 }] }] } } })
    const { response, files, manifest } = await exported({})

    expect(response.headers.get('content-type')).toBe('application/zip')
    expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename="wallcal-backup-\d{4}-\d{2}-\d{2}\.zip"$/)
    expect(Object.keys(files)).toEqual(['manifest.json'])
    expect(manifest).toMatchObject({ format: 'wallcal-backup', version: 1, secrets: null, star_counts: null })
    expect(manifest.secret_names).toEqual(expect.arrayContaining(['homeassistant_token', 'remote_pin']))
    expect(manifest.config.homeassistant).toEqual({ url: 'http://127.0.0.1:9', token: { $secret: 'homeassistant_token' } })
    expect(manifest.layouts.map(layout => layout.name)).toEqual(['Frame'])
    const text = strFromU8(files['manifest.json']!)
    for (const secret of [TOKEN, PIN]) expect(text).not.toContain(secret)
  })

  it('holds the secrets and the stars when asked', async () => {
    const { manifest } = await exported({ secrets: true, star_counts: true })

    expect(manifest.secrets).toMatchObject({ homeassistant_token: TOKEN, remote_pin: PIN })
    expect(manifest.star_counts).toEqual([])
  })

  it('refuses a body it doesn\'t know', async () => {
    expect((await fetch('/api/settings/export', { method: 'POST', headers: right, body: JSON.stringify({ everything: true }) })).status).toBe(400)
  })
})
