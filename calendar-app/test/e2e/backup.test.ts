import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, fetch, setup } from '@nuxt/test-utils/e2e'
import { backupManifestSchema } from '../../shared/backup'
import type { BackupManifest, ImportPreview } from '../../shared/backup'
import { PIN_HEADER } from '../../shared/remote'
import { builtApp } from '../helpers/builtApp'

// The backup (issue 207): the download is PIN-guarded, a zip whose manifest
// passes its own schema, with the secrets named and left out unless asked
// for; the import checks a file, says what it would change, and saves it.
const appDir = fileURLToPath(new URL('../..', import.meta.url))

describe('the backup export and import', async () => {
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

  async function imported(bytes: Uint8Array, fields: Record<string, string> = {}, headers: Record<string, string> = { [PIN_HEADER]: PIN }) {
    const form = new FormData()
    form.append('file', new Blob([bytes]), 'backup.zip')
    for (const [name, value] of Object.entries(fields)) form.append(name, value)
    const response = await fetch('/api/settings/import', { method: 'POST', headers, body: form })
    return { status: response.status, body: await response.json() as ImportPreview & { data?: ImportPreview & { problems?: string[] } } }
  }

  it('needs the PIN to import', async () => {
    const { files } = await exported({})
    expect((await imported(zipSync(files), {}, {})).status).toBe(401)
  })

  it('previews an import, saving nothing, then applies it', async () => {
    const { files } = await exported({})
    const zip = zipSync(files)
    const layouts = await $fetch<{ id: string, name: string }[]>('/api/layouts')
    const frame = layouts.find(layout => layout.name === 'Frame')!
    await $fetch(`/api/layouts/${frame.id}`, { method: 'DELETE', headers: { [PIN_HEADER]: PIN } })

    const preview = await imported(zip)
    expect(preview.status).toBe(200)
    // The secrets are saved here, so a backup without them needs none typed in.
    expect(preview.body).toMatchObject({ source: 'backup', mode: 'replace', missing_secrets: [], problems: [], applied: false })
    expect(preview.body.changes.layouts).toEqual({ added: ['Frame'], changed: [], removed: [] })
    expect((await $fetch<{ name: string }[]>('/api/layouts')).map(layout => layout.name)).not.toContain('Frame')

    const applied = await imported(zip, { apply: 'true', mode: 'merge' })
    expect(applied.status).toBe(200)
    expect(applied.body).toMatchObject({ mode: 'merge', applied: true })
    expect((await $fetch<{ name: string }[]>('/api/layouts')).map(layout => layout.name)).toContain('Frame')
  })

  it('names what is wrong with a file, and saves nothing while anything is', async () => {
    const bad = await imported(strToU8('people: [unclosed'))
    expect(bad.status).toBe(400)
    expect(bad.body.data?.problems?.length).toBeGreaterThan(0)

    const { files } = await exported({})
    const manifest = JSON.parse(strFromU8(files['manifest.json']!)) as BackupManifest
    manifest.layouts = manifest.layouts.map(layout => ({ ...layout, photo_feed: 'no-such-feed' }))
    files['manifest.json'] = strToU8(JSON.stringify(manifest))
    const refused = await imported(zipSync(files), { apply: 'true' })
    expect(refused.status).toBe(400)
    expect(refused.body.data?.problems).toEqual(expect.arrayContaining([expect.stringContaining('The layout Frame')]))
    expect(refused.body.data?.applied).toBe(false)

    expect((await imported(zipSync(files), { mode: 'everything' })).status).toBe(400)
  })
})
