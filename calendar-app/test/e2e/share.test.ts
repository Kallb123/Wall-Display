import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import sharp from 'sharp'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, fetch, setup, url } from '@nuxt/test-utils/e2e'
import type { DisplaySettings, DisplayState } from '../../shared/display'
import { PIN_HEADER } from '../../shared/remote'
import { photoHistoryResponseSchema } from '../../shared/photoHistory'
import { photoResponseSchema } from '../../shared/photos'
import type { SharedPhotosStatus } from '../../shared/sharing'
import { ffmpegAvailable } from '../../server/photos/transcode'
import { builtApp } from '../helpers/builtApp'

// Sharing photos to a wall (PR W.1): the upload route, the list, the delete, the file route and
// the photo route's answer while a share lasts. Three servers: the dev config with a PIN (with the
// photos block, so the Shared feed is one of several), the same with no photos block at all, and
// with sharing turned off. The tests of one server build on each other. Pictures are made here with sharp.
const appDir = fileURLToPath(new URL('../..', import.meta.url))
const MB = 1024 * 1024
const exec = promisify(execFile)
const hasFfmpeg = await ffmpegAvailable()

const jpeg = (colour: { r: number, g: number, b: number }, width = 320, height = 200) =>
  sharp({ create: { width, height, channels: 3, background: colour } }).jpeg().toBuffer()

/** A phone photo: sideways with an orientation, and carrying a GPS position and the camera. */
const phonePhoto = () =>
  sharp({ create: { width: 320, height: 200, channels: 3, background: { r: 30, g: 120, b: 200 } } }).jpeg().withMetadata({
    orientation: 6,
    exif: {
      IFD0: { Make: 'Acme Camera' },
      IFD2: { DateTimeOriginal: '2024:07:14 10:30:00' },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 30/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '0/1 7/1 0/1' },
    },
  }).toBuffer()

interface Upload { files: (Buffer | Uint8Array)[], fields?: Record<string, string>, headers?: Record<string, string> }

function uploadTo(display: string, { files, fields = {}, headers = {} }: Upload) {
  const body = new FormData()
  for (const [index, file] of files.entries()) body.append('file', new Blob([new Uint8Array(file)]), `photo-${index}.bin`)
  for (const [name, value] of Object.entries(fields)) body.append(name, value)
  return fetch(`/api/displays/${display}/share`, { method: 'POST', body, headers })
}

const message = async (response: Response) => ((await response.json()) as { message: string }).message
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

function prepare(change: (config: string) => string) {
  const dir = mkdtempSync(join(tmpdir(), 'wallcal-e2e-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const configFile = join(dir, 'config.yaml')
  const devConfig = readFileSync(join(appDir, 'config.dev.yaml'), 'utf8')
    .replaceAll('file:./', `file:${appDir}/`)
    .replace('path: ./test/fixtures/photos', `path: ${appDir}/test/fixtures/photos`)
  writeFileSync(configFile, change(devConfig))
  return { dir, configFile, sharedDir: join(dir, 'data', 'shared'), env: { WALLCAL_CONFIG_FILE: configFile, WALLCAL_DATA_DIR: join(dir, 'data') } }
}

describe('sharing photos, with a PIN', async () => {
  const server = prepare(config => `${config}\nremote:\n  pin: "2468"\n`)
  await setup({ ...builtApp, env: server.env })

  const right = { [PIN_HEADER]: '2468' }
  const wrong = { [PIN_HEADER]: '1357' }
  const stored = () => existsSync(server.sharedDir) ? readdirSync(server.sharedDir).filter(name => !name.startsWith('.')).sort() : []
  const shared = () => $fetch<SharedPhotosStatus>('/api/shared')
  const stateOf = (display = 'hallway') => $fetch<DisplayState>(`/api/displays/${display}/state`)
  const nextPhoto = async (display = 'hallway') => photoResponseSchema.parse(await $fetch(`/api/photos/next?display=${display}`))
  const share = (files: Buffer[], fields: Record<string, string> = {}, display = 'hallway') => uploadTo(display, { files, fields, headers: right })

  let first: { id: string, width: number, height: number }

  it('answers 401 without the PIN and with a wrong one, before it says whether the display exists, and stores nothing', async () => {
    const files = [await jpeg({ r: 200, g: 0, b: 0 })]
    for (const headers of [{}, wrong]) {
      const response = await uploadTo('hallway', { files, headers })
      expect(response.status).toBe(401)
    }
    expect((await uploadTo('garage', { files })).status).toBe(401)
    expect(stored()).toEqual([])
    expect((await shared()).count).toBe(0)
  })

  it('starts with an empty list, the config\'s settings, and the Shared feed not offered yet', async () => {
    expect(await shared()).toEqual({ enabled: true, hold_minutes: 5, keep_days: 90, max_mb: 2000, max_video_seconds: 120, bytes: 0, count: 0, photos: [] })
    expect((await $fetch<DisplaySettings[]>('/api/displays'))[0]!.photo_sources).toEqual(['local'])
  })

  it('shares a phone photo: upright, with the location and camera gone, and on the wall before it answers', async () => {
    const response = await share([await phonePhoto()], { caption: '  Beach day\n', hold: '10' })

    expect(response.status).toBe(200)
    const answer = (await response.json()) as { photos: { id: string, width: number, height: number }[] }
    expect(answer.photos).toHaveLength(1)
    first = answer.photos[0]!
    expect(first.id).toMatch(/^[0-9a-f]{64}$/)
    // Stored 320×200 and turned a quarter.
    expect([first.width, first.height]).toEqual([200, 320])

    const state = await stateOf()
    expect(state).toMatchObject({ view: 'photo', screen: 'on', shared: { photos: [first.id], index: 0 } })
    const until = new Date(state.shared!.until!).getTime()
    expect(until - Date.now()).toBeGreaterThan(9 * 60_000)
    expect(until - Date.now()).toBeLessThanOrEqual(10 * 60_000)
    expect(stored()).toEqual([`${first.id}.webp`])
  })

  it('stores the cleaned file under the hash of its bytes, with no metadata, and serves it with nosniff and for ever', async () => {
    const file = readFileSync(join(server.sharedDir, `${first.id}.webp`))
    expect(sha256(file)).toBe(first.id)
    const metadata = await sharp(file).metadata()
    expect([metadata.format, metadata.width, metadata.height]).toEqual(['webp', 200, 320])
    expect(metadata.exif).toBeUndefined()
    expect(metadata.xmp).toBeUndefined()
    expect(file.toString('latin1')).not.toContain('Acme')
    expect(file.toString('latin1')).not.toContain('GPS')

    const response = await fetch(`/shared/${first.id}.webp`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/webp')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(Buffer.from(await response.arrayBuffer()).equals(file)).toBe(true)
  })

  it('lists it in GET /api/shared, newest first, with its caption and date taken, and says it is on the wall', async () => {
    const list = await shared()
    expect(list).toMatchObject({ enabled: true, count: 1, photos: [{ id: first.id, url: `/shared/${first.id}.webp`, width: 200, height: 320, caption: 'Beach day', taken_at: '2024-07-14T10:30:00.000Z', display_id: 'hallway', on_show: true }] })
    expect(list.bytes).toBe(statBytes(first.id))
    expect(new Date(list.photos[0]!.shared_at).getTime()).toBeGreaterThan(Date.now() - 60_000)
    // Nothing about who shared it.
    expect(JSON.stringify(list)).not.toMatch(/ip|address|user|agent/i)
  })

  function statBytes(id: string) {
    return readFileSync(join(server.sharedDir, `${id}.webp`)).length
  }

  it('answers GET /api/photos/next with the share\'s photo, the caption as its credit, rendered for the stage, and notes it in the history', async () => {
    const { photo, interval_seconds } = await nextPhoto()

    expect(photo).toMatchObject({ id: `shared:${first.id}`, provider: 'shared', credit: 'Beach day', width: 200, height: 320, orientation: 'portrait', taken_at: '2024-07-14T10:30:00.000Z' })
    expect(interval_seconds).toBe(15)
    const image = await sharp(Buffer.from(await (await fetch(photo!.url)).arrayBuffer())).metadata()
    expect([image.format, image.width, image.height]).toEqual(['webp', 2560, 1440])

    // Asked again, it is still that photo (the playlist doesn't move), and it is noted in the history once.
    expect((await nextPhoto()).photo!.id).toBe(`shared:${first.id}`)
    const history = photoHistoryResponseSchema.parse(await $fetch('/api/displays/hallway/photo-history?limit=10'))
    const entries = history.entries.filter(entry => entry.photo_id === `shared:${first.id}`)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ feed: 'shared', feed_name: 'Shared', provider: 'shared', credit: 'Beach day' })
  })

  it('answers with a portrait stage and a box, and as a still with ?media=1', async () => {
    const portrait = photoResponseSchema.parse(await $fetch('/api/photos/next?display=hallway&orientation=portrait&width=400&height=640&media=1')).photo!
    expect(portrait).toMatchObject({ id: `shared:${first.id}`, kind: 'photo', video_url: null })
    const image = await sharp(Buffer.from(await (await fetch(portrait.url)).arrayBuffer())).metadata()
    expect(image.width).toBeLessThanOrEqual(1440)
  })

  it('offers the Shared feed to the displays now there is a photo in it', async () => {
    expect((await $fetch<DisplaySettings[]>('/api/displays'))[0]!.photo_sources).toEqual(['local', 'shared'])
  })

  it('stores the same picture once when it is shared again, and moves it to the top with the new caption', async () => {
    const again = await share([await phonePhoto()], { caption: 'Beach, again' })
    // The same picture, encoded again, is the same bytes.
    expect(((await again.json()) as { photos: { id: string }[] }).photos[0]!.id).toBe(first.id)

    expect(stored()).toHaveLength(1)
    expect(await shared()).toMatchObject({ count: 1, photos: [{ id: first.id, caption: 'Beach, again', display_id: 'hallway' }] })
    expect(await stateOf()).toMatchObject({ shared: { photos: [first.id] } })
  })

  it('shares several photos in order, answering each once, holding until changed when asked', async () => {
    const files = [await jpeg({ r: 220, g: 20, b: 20 }), await jpeg({ r: 20, g: 220, b: 20 }), await jpeg({ r: 20, g: 20, b: 220 })]
    const response = await share([files[0]!, files[1]!, files[0]!, files[2]!], { hold: 'until_changed' })

    const { photos } = (await response.json()) as { photos: { id: string }[] }
    expect(photos).toHaveLength(3)
    expect(await stateOf()).toMatchObject({ shared: { photos: photos.map(photo => photo.id), index: 0, until: null } })
    expect((await nextPhoto()).photo!.id).toBe(`shared:${photos[0]!.id}`)
    expect((await shared()).count).toBe(4)
  })

  it('refuses the whole request, storing nothing, if any file in it is refused', async () => {
    const before = stored()
    const listBefore = await shared()
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')

    const response = await share([await jpeg({ r: 1, g: 2, b: 3 }), svg])

    expect(response.status).toBe(415)
    expect(await message(response)).toBe("SVG pictures can't be shared")
    expect(stored()).toEqual(before)
    expect(await shared()).toEqual(listBefore)
  })

  it('says what is wrong with a file that is not a picture, whatever it is called', async () => {
    const cases: [string, Buffer, string][] = [
      ['an SVG', Buffer.from('<?xml version="1.0"?><svg width="1" height="1"/>'), "SVG pictures can't be shared"],
      ['a video that is not one', Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(16)]), hasFfmpeg ? "That file isn't a picture or a video" : "This wall can't take videos: ffmpeg isn't installed on its server"],
      ['text', Buffer.from('not a picture'), "That file isn't a picture"],
      ['a HEIC photo', Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(4), Buffer.from('mif1heic'), Buffer.alloc(32)]), "This HEIC photo can't be read here. Share it as a JPEG instead (Google Photos and Immich both offer that)"],
    ]
    for (const [name, file, expected] of cases) {
      const response = await share([file])
      expect(response.status, name).toBe(415)
      expect(await message(response), name).toBe(expected)
    }
  })

  it('answers 400 for no file, a bad hold and a bad caption, and stores nothing', async () => {
    const good = [await jpeg({ r: 9, g: 9, b: 9 })]
    const before = stored()
    expect([(await share([])).status, await message(await share([]))]).toEqual([400, 'file is required'])
    for (const hold of ['0', '1441', '-5', '2.5', 'forever', '1e3']) {
      const response = await share(good, { hold })
      expect([hold, response.status]).toEqual([hold, 400])
    }
    const long = await share(good, { caption: 'x'.repeat(121) })
    expect(long.status).toBe(400)
    expect(await message(long)).toContain('120')
    expect(stored()).toEqual(before)
    // At the limits, it is accepted: 120 characters and a day.
    expect((await share(good, { caption: 'y'.repeat(120), hold: '1440' })).status).toBe(200)
    expect((await share(good, { hold: '1' })).status).toBe(200)
  })

  it('strips control characters from the caption, and keeps none when nothing is left', async () => {
    const file = await jpeg({ r: 77, g: 8, b: 99 })
    expect((await share([file], { caption: 'Line one\r\nline\ttwo\u0007' })).status).toBe(200)
    expect((await shared()).photos[0]!.caption).toBe('Line one  line two')
    expect((await share([await jpeg({ r: 78, g: 8, b: 99 })], { caption: ' \n\t ' })).status).toBe(200)
    expect((await shared()).photos[0]!.caption).toBeNull()
  })

  it('answers 404 for a display that is not in the config', async () => {
    const response = await share([await jpeg({ r: 5, g: 5, b: 5 })], {}, 'garage')
    expect(response.status).toBe(404)
    expect(await message(response)).toBe('Unknown display "garage"')
  })

  it('answers 413 for more than 20 files, and for a picture over 25 MB', async () => {
    const before = stored()
    const many = await share(Array.from({ length: 21 }, () => Buffer.from('x')))
    expect(many.status).toBe(413)
    expect(await message(many)).toBe('Too many photos, the most is 20 at once')

    const big = await share([Buffer.alloc(25 * MB + 1, 1)])
    expect(big.status).toBe(413)
    expect(await message(big)).toBe('That picture is too large. The most is 25 MB')
    expect(stored()).toEqual(before)
  })

  it('answers 411 with no Content-Length, and 413 for a length over 250 MB before the body is read', async () => {
    const send = (headers: Record<string, string>) => new Promise<{ status: number, body: string }>((resolve, reject) => {
      const target = new URL(url('/api/displays/hallway/share'))
      const req = request({ host: target.hostname, port: target.port, path: target.pathname, method: 'POST', headers: { ...right, 'content-type': 'multipart/form-data; boundary=x', ...headers } }, (res) => {
        let body = ''
        res.on('data', chunk => (body += chunk))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
      })
      req.on('error', reject)
      if (headers['content-length'] === undefined) {
        // Chunked, so there is no length.
        req.write('--x--\r\n')
        req.end()
      } else {
        // Says it is 251 MB, and sends none of it: the answer comes from the header alone.
        req.flushHeaders()
        setTimeout(() => req.destroy(), 4000).unref()
      }
    })

    expect((await send({})).status).toBe(411)
    const huge = await send({ 'content-length': String(251 * MB) })
    expect(huge.status).toBe(413)
    expect(huge.body).toContain('The upload is too large, the most is 250 MB')
  })

  it('refuses a DELETE with no PIN or a wrong one, a malformed id with 400 and an unknown one with 404', async () => {
    expect((await fetch(`/api/shared/${first.id}`, { method: 'DELETE' })).status).toBe(401)
    expect((await fetch(`/api/shared/${first.id}`, { method: 'DELETE', headers: wrong })).status).toBe(401)
    for (const id of ['abc', 'A'.repeat(64), `${first.id}0`, '..%2f..%2fwallcal.db', 'wallcal.db']) {
      expect((await fetch(`/api/shared/${id}`, { method: 'DELETE', headers: right })).status, id).toBe(400)
    }
    expect((await fetch(`/api/shared/${'e'.repeat(64)}`, { method: 'DELETE', headers: right })).status).toBe(404)
    expect((await shared()).photos.some(photo => photo.id === first.id)).toBe(true)
  })

  it('deletes a photo from the list, the folder, the feed and the share that holds it, which ends when it was the only one', async () => {
    const response = await share([await jpeg({ r: 40, g: 40, b: 40 })], { hold: 'until_changed' })
    const only = ((await response.json()) as { photos: { id: string }[] }).photos[0]!.id
    expect((await stateOf()).shared!.photos).toEqual([only])
    expect((await nextPhoto()).photo!.id).toBe(`shared:${only}`)
    const deleted = await fetch(`/api/shared/${only}`, { method: 'DELETE', headers: right })

    expect(deleted.status).toBe(204)
    expect((await shared()).photos.some(photo => photo.id === only)).toBe(false)
    expect(stored()).not.toContain(`${only}.webp`)
    expect((await fetch(`/shared/${only}.webp`)).status).toBe(404)
    expect((await stateOf()).shared).toBeNull()
    // The display is back to its own feed: the folder's photos.
    expect((await nextPhoto()).photo!.provider).toBe('local')
    expect((await fetch(`/api/shared/${only}`, { method: 'DELETE', headers: right })).status).toBe(404)
  })

  it('takes one photo off a share of several, and ends the share and stops offering Shared when the last is deleted', async () => {
    const files = [await jpeg({ r: 220, g: 20, b: 20 }), await jpeg({ r: 20, g: 220, b: 20 }), await jpeg({ r: 20, g: 20, b: 220 })]
    const [a, b, c] = ((await (await share(files, { hold: 'until_changed' })).json()) as { photos: { id: string }[] }).photos.map(photo => photo.id) as [string, string, string]
    await fetch(`/api/shared/${a}`, { method: 'DELETE', headers: right })
    expect(await stateOf()).toMatchObject({ shared: { photos: [b, c], index: 0 } })
    expect((await nextPhoto()).photo!.id).toBe(`shared:${b}`)

    for (const photo of (await shared()).photos) expect((await fetch(`/api/shared/${photo.id}`, { method: 'DELETE', headers: right })).status).toBe(204)
    expect((await stateOf()).shared).toBeNull()
    expect(await shared()).toMatchObject({ count: 0, bytes: 0, photos: [] })
    expect(stored()).toEqual([])
    expect((await $fetch<DisplaySettings[]>('/api/displays'))[0]!.photo_sources).toEqual(['local'])
  })

  it('serves nothing for a name that is not a stored hash, and no path gets in', async () => {
    const id = 'c'.repeat(64)
    for (const name of [`${id}.webp`, `${id}.png`, `${id}`, 'wallcal.db', `..%2f${id}.webp`, `${id}.webp/`, `${id.toUpperCase()}.webp`, `${id.slice(1)}.webp`]) {
      expect((await fetch(`/shared/${name}`)).status, name).toBe(404)
    }
  })

  it('offers the remote as a share target for the display it was installed for, and says sharing and the hold in the settings', async () => {
    const manifest = await $fetch<Record<string, unknown>>('/remote.webmanifest?id=hallway')
    expect(manifest.share_target).toEqual({
      action: '/remote/share?id=hallway',
      method: 'POST',
      enctype: 'multipart/form-data',
      params: { title: 'title', text: 'text', files: [{ name: 'file', accept: ['image/*', 'video/*'] }] },
    })
    expect((await $fetch<DisplaySettings[]>('/api/displays'))[0]!.share).toEqual({ enabled: true, hold_minutes: 5 })
  })

  it('answers a share posted to the remote with a 303 back to it, with no PIN, reading nothing', async () => {
    const before = stored()
    const form = new FormData()
    form.append('file', new Blob([await jpeg({ r: 1, g: 2, b: 3 })], { type: 'image/jpeg' }), 'a.jpg')
    const fallback = await fetch('/remote/share?id=hallway', { method: 'POST', body: form, redirect: 'manual' })
    expect(fallback.status).toBe(303)
    expect(fallback.headers.get('location')).toBe('/remote?id=hallway&share=unavailable')
    const noId = await fetch('/remote/share', { method: 'POST', redirect: 'manual' })
    expect(noId.status).toBe(303)
    expect(noId.headers.get('location')).toBe('/remote?share=unavailable')
    expect(stored()).toEqual(before)
  })

  it.skipIf(!hasFfmpeg)('shares a small video: silent MP4 and poster stored, answered as a video, and the work folder left empty', async () => {
    const file = join(server.dir, 'clip.mp4')
    await exec('ffmpeg', ['-v', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', 'testsrc=s=160x90:r=10:d=1', '-f', 'lavfi', '-i', 'sine=d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-metadata', 'location=+51.5-000.1/', file])
    const response = await share([readFileSync(file)], { hold: '5' })

    expect(response.status).toBe(200)
    const answer = (await response.json()) as { photos: { id: string, width: number, height: number, kind: string }[] }
    expect(answer.photos).toHaveLength(1)
    const video = answer.photos[0]!
    expect(video).toMatchObject({ kind: 'video', width: 160, height: 90 })
    expect(stored()).toEqual(expect.arrayContaining([`${video.id}.mp4`, `${video.id}.webp`]))
    expect(readFileSync(join(server.sharedDir, `${video.id}.mp4`)).toString('latin1')).not.toContain('+51.5')
    expect(await stateOf()).toMatchObject({ shared: { photos: [video.id] } })
    expect((await shared()).photos[0]).toMatchObject({ id: video.id, kind: 'video', url: `/shared/${video.id}.webp` })
    expect(readdirSync(join(server.sharedDir, '.work'))).toEqual([])
  })

  it('includes no PIN or path in the list', async () => {
    const text = JSON.stringify(await shared())
    for (const secret of ['2468', server.dir, 'file:']) expect(text).not.toContain(secret)
  })
})

describe('sharing photos, with no photos block', async () => {
  const server = prepare(config => config.slice(0, config.indexOf('\n# Photo frame mode')))
  await setup({ ...builtApp, env: server.env })

  it('has nothing to show and offers no photo source until something is shared', async () => {
    expect(await $fetch('/api/photos/next?display=hallway')).toEqual({ photo: null })
    expect((await $fetch<DisplaySettings[]>('/api/displays'))[0]!.photo_sources).toEqual([])
    expect(await $fetch<SharedPhotosStatus>('/api/shared')).toMatchObject({ enabled: true, count: 0 })
  })

  it('shows a shared photo, and offers Shared as the one source', async () => {
    const response = await uploadTo('hallway', { files: [await jpeg({ r: 120, g: 40, b: 160 })], fields: { caption: 'Hello' } })
    expect(response.status).toBe(200)

    const { photo, interval_seconds } = photoResponseSchema.parse(await $fetch('/api/photos/next?display=hallway'))
    expect(photo).toMatchObject({ provider: 'shared', credit: 'Hello' })
    expect(interval_seconds).toBe(60)
    expect((await $fetch<DisplaySettings[]>('/api/displays'))[0]!.photo_sources).toEqual(['shared'])
  })
})

describe('sharing photos, turned off', async () => {
  const server = prepare(config => `${config}\nshare:\n  enabled: false\n  hold_minutes: 12\n`)
  await setup({ ...builtApp, env: server.env })

  it('refuses a share with 404, and lists nothing', async () => {
    const response = await uploadTo('hallway', { files: [await jpeg({ r: 1, g: 1, b: 1 })] })
    expect(response.status).toBe(404)
    expect(await message(response)).toBe('Sharing is turned off')
    expect(await $fetch<SharedPhotosStatus>('/api/shared')).toEqual({ enabled: false, hold_minutes: 12, keep_days: 90, max_mb: 2000, max_video_seconds: 120, bytes: 0, count: 0, photos: [] })
    expect(existsSync(server.sharedDir)).toBe(false)
  })

  it('is not a share target with sharing off, and says so in the settings', async () => {
    expect(await $fetch('/remote.webmanifest?id=hallway')).not.toHaveProperty('share_target')
    expect((await $fetch<DisplaySettings[]>('/api/displays'))[0]!.share).toEqual({ enabled: false, hold_minutes: 12 })
  })

  it('still checks the display first, and keeps the other photo sources as they were', async () => {
    expect((await uploadTo('garage', { files: [await jpeg({ r: 1, g: 1, b: 1 })] })).status).toBe(404)
    expect((await $fetch<DisplaySettings[]>('/api/displays'))[0]!.photo_sources).toEqual(['local'])
    expect(photoResponseSchema.parse(await $fetch('/api/photos/next?display=hallway')).photo!.provider).toBe('local')
  })
})
