import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, fetch, setup, url } from '@nuxt/test-utils/e2e'
import type { DisplaySettings, ServerMessage } from '../../shared/display'
import type { PhotoSourceSettings, PhotosSettingsStatus, SettingsRefusal } from '../../shared/settings'
import { builtApp } from '../helpers/builtApp'

// The Photos tab's photo sources and sharing (issue 207): the frame, Immich,
// Unsplash, the local folder, the feeds and `share`, saved into the config in
// the database and followed with no restart: each save starts the photo
// service again, and the walls are sent the sources they may choose from.
// Immich is not there; the service only needs to list it and fail. The tests
// build on each other, in order.
const appDir = fileURLToPath(new URL('../..', import.meta.url))

describe('the photo sources API', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wallcal-e2e-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const IMMICH_KEY = 'immich-key-SECRET-photos-0123456789'
  const UNSPLASH_KEY = 'unsplash-key-SECRET-photos-9876543210'
  const URL_PATH = 'immich-path-SECRET'
  const json = { 'content-type': 'application/json' }

  const configFile = join(dir, 'config.yaml')
  const dev = readFileSync(join(appDir, 'config.dev.yaml'), 'utf8')
    .replaceAll('file:./', `file:${appDir}/`)
    .replace('path: ./test/fixtures/photos', `path: ${appDir}/test/fixtures/photos`)
  writeFileSync(configFile, dev)

  await setup({ ...builtApp, env: { WALLCAL_CONFIG_FILE: configFile, WALLCAL_DATA_DIR: join(dir, 'data') } })

  async function send(method: string, path: string, body?: unknown) {
    const response = await fetch(path, { method, headers: json, body: body === undefined ? undefined : JSON.stringify(body) })
    const text = await response.text()
    for (const secret of [IMMICH_KEY, UNSPLASH_KEY, URL_PATH]) expect(text, `${method} ${path} holds a secret`).not.toContain(secret)
    return { status: response.status, data: text ? JSON.parse(text) as Record<string, unknown> : {} }
  }
  const refusal = (answer: { data: Record<string, unknown> }) => answer.data.data as SettingsRefusal
  const settings = () => $fetch<PhotoSourceSettings>('/api/settings/photo-settings')

  /** Waits until the photo service, started again, lists these feeds. */
  async function feedsListed(ids: string[]) {
    const deadline = Date.now() + 10_000
    for (;;) {
      const status = await $fetch<PhotosSettingsStatus>('/api/settings/photos')
      const listed = status.configured ? status.providers.map(provider => provider.id) : []
      if (JSON.stringify(listed) === JSON.stringify(ids)) return status
      if (Date.now() > deadline) throw new Error(`the photo service lists ${JSON.stringify(listed)}, not ${JSON.stringify(ids)}`)
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }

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

  it('reads the photo sources and sharing', async () => {
    const answer = await send('GET', '/api/settings/photo-settings')
    expect(answer.status).toBe(200)
    expect(answer.data).toMatchObject({
      photos: { match_orientation: false, cache_max_mb: 2048, immich: null, unsplash: null, local: { path: join(appDir, 'test/fixtures/photos'), videos: false, animations: true }, feeds: [] },
      share: { enabled: true },
    })
  })

  it('sets the frame, and names a wrong field', async () => {
    const saved = await send('PUT', '/api/settings/photos', { interval_seconds: 45, match_orientation: true, cache_max_mb: 256, video: { max_seconds: 30 } })
    expect(saved.data).toMatchObject({ photos: { interval_seconds: 45, match_orientation: true, cache_max_mb: 256, video: { max_seconds: 30, long: 'trim' } } })
    const wrong = await send('PUT', '/api/settings/photos', { match_orientation: true, cache_max_mb: 256, video: { max_height: 1081 } })
    expect(wrong.status).toBe(400)
    expect(refusal(wrong).fields).toEqual({ 'video.max_height': 'must be an even number' })
  })

  it('sets up Immich with a write-only address and key, and the photo service lists it, live', async () => {
    const wall = connect('display=hallway&role=display')
    await wall.opened
    const from = wall.messages.length

    const missing = await send('PUT', '/api/settings/photos/immich', { album_ids: ['a1'] })
    expect(refusal(missing).fields).toEqual({ url: 'is needed, as none is saved yet', api_key: 'is needed, as none is saved yet' })

    const saved = await send('PUT', '/api/settings/photos/immich', { url: `http://127.0.0.1:9/${URL_PATH}`, api_key: IMMICH_KEY, album_ids: ['a1'] })
    expect(saved.status).toBe(200)
    expect((saved.data as unknown as PhotoSourceSettings).photos?.immich).toMatchObject({ where: '127.0.0.1:9', api_key: 'saved', mode: null, album_ids: ['a1'] })
    await feedsListed(['immich', 'local'])

    const sent = await wall.next(message => message.type === 'settings.updated' && message.settings.photo_sources.includes('immich'), from)
    expect(sent).toMatchObject({ type: 'settings.updated', display_id: 'hallway' })
    wall.socket.close()

    // Left out, the address and key are kept.
    expect((await send('PUT', '/api/settings/photos/immich', { mode: 'random' })).data).toMatchObject({ photos: { immich: { where: '127.0.0.1:9', api_key: 'saved', mode: 'random' } } })
  })

  it('sets up Unsplash, adds feeds from it, and refuses to take it away while a feed uses it', async () => {
    expect((await send('PUT', '/api/settings/photos/unsplash', { access_key: UNSPLASH_KEY, topics: ['nature'] })).status).toBe(200)
    const added = await send('POST', '/api/settings/photos/feeds', { id: 'sea', name: 'Sea', unsplash: { query: 'sea' } })
    expect(added.status).toBe(200)
    expect((await settings()).photos?.feeds).toEqual([{ id: 'sea', name: 'Sea', source: 'unsplash', unsplash: { query: 'sea' } }])
    await feedsListed(['immich', 'local', 'unsplash', 'sea'])

    const refused = await send('DELETE', '/api/settings/photos/unsplash')
    expect(refused.status).toBe(400)
    expect(refusal(refused).problems).toEqual(['Unsplash is still the source of the feed sea'])
  })

  it('edits a feed, refuses a taken id, and answers an unknown one with 404', async () => {
    expect((await send('PUT', '/api/settings/photos/feeds/sea', { name: 'The sea', unsplash: { query: 'ocean', count: 30 } })).data)
      .toMatchObject({ photos: { feeds: [{ id: 'sea', name: 'The sea', unsplash: { query: 'ocean', count: 30 } }] } })
    expect(refusal(await send('POST', '/api/settings/photos/feeds', { id: 'sea', local: { path: '/srv' } })).fields).toEqual({ id: 'is already the id of a feed' })
    expect((await send('PUT', '/api/settings/photos/feeds/nope', { local: { path: '/srv' } })).status).toBe(404)
  })

  it('refuses to remove a feed while a layout shows it', async () => {
    const layout = await send('POST', '/api/layouts', { name: 'Sea frame', landscape: { rows: [{ size: 1, panes: [{ component: 'photo', size: 1 }] }] }, portrait: { rows: [{ size: 1, panes: [{ component: 'photo', size: 1 }] }] }, photo_feed: 'sea' })
    expect(layout.status).toBe(201)
    const refused = await send('DELETE', '/api/settings/photos/feeds/sea')
    expect(refused.status).toBe(400)
    expect(refusal(refused).problems).toEqual(['The feed sea is still shown by the layout Sea frame'])
    expect((await send('DELETE', `/api/layouts/${String(layout.data.id)}`)).status).toBeLessThan(300)
    expect((await send('DELETE', '/api/settings/photos/feeds/sea')).data).toMatchObject({ photos: { feeds: [] } })
  })

  it('takes Unsplash and Immich away, and the photo service stops listing them', async () => {
    expect((await send('DELETE', '/api/settings/photos/unsplash')).status).toBe(200)
    expect((await send('DELETE', '/api/settings/photos/immich')).data).toMatchObject({ photos: { immich: null, unsplash: null } })
    await feedsListed(['local'])
  })

  it('turns sharing off and on, and the walls lose and get back the Shared feed', async () => {
    const share = { enabled: false, hold_minutes: 10, keep_days: 30, max_mb: 500, max_video_seconds: 60 }
    expect((await send('PUT', '/api/settings/share', share)).data).toMatchObject({ share })
    const off = await $fetch<DisplaySettings[]>('/api/displays')
    expect(off[0]!.photo_sources).not.toContain('shared')
    const wrong = await send('PUT', '/api/settings/share', { ...share, enabled: true, hold_minutes: 0 })
    expect(Object.keys(refusal(wrong).fields)).toEqual(['hold_minutes'])
    expect((await send('PUT', '/api/settings/share', { ...share, enabled: true })).status).toBe(200)
  })

  it('includes no key or Immich address in any GET response', async () => {
    await send('PUT', '/api/settings/photos/immich', { url: `http://127.0.0.1:9/${URL_PATH}`, api_key: IMMICH_KEY, album_ids: ['a1'] })
    await send('PUT', '/api/settings/photos/unsplash', { access_key: UNSPLASH_KEY })
    for (const path of ['/api/settings/photo-settings', '/api/settings/photos', '/api/settings/setup', '/api/displays', '/api/photo-pools', '/api/schemas']) {
      const text = await (await fetch(path)).text()
      for (const secret of [IMMICH_KEY, UNSPLASH_KEY, URL_PATH, 'http://127.0.0.1']) expect(text, `${path} holds ${secret}`).not.toContain(secret)
    }
  })
})
