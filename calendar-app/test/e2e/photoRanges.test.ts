import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { fetch, setup } from '@nuxt/test-utils/e2e'
import { builtApp } from '../helpers/builtApp'

// GET /photos/<hash>.mp4 with HTTP Range, against the built app. The clip is
// made with ffmpeg here and written into the app's photo folder under a name of
// the right shape (the route only checks the shape, not the hash), so no
// transcode or database row is needed. Skipped, with a message, without ffmpeg.
const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0
if (!hasFfmpeg) console.warn('[photoRanges] ffmpeg is not installed: the mp4 Range tests are skipped')

describe.skipIf(!hasFfmpeg)('serving a video with Range', async () => {
  const appDir = fileURLToPath(new URL('../..', import.meta.url))
  const dir = mkdtempSync(join(tmpdir(), 'wallcal-e2e-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const configFile = join(dir, 'config.yaml')
  const devConfig = readFileSync(join(appDir, 'config.dev.yaml'), 'utf8')
  // The dev config without its `photos` block (the last in the file) and with sharing off, so no photo service runs: it would delete
  // a file in the photo folder that no row refers to, as it does after each listing. (With sharing on, the service runs for the Shared feed alone.)
  const withoutPhotos = devConfig.slice(0, devConfig.search(/^photos:/m))
  expect(withoutPhotos.length).toBeGreaterThan(0)
  expect(withoutPhotos).not.toMatch(/^photos:/m)
  writeFileSync(configFile, `${withoutPhotos.replaceAll('file:./', `file:${appDir}/`)}\nshare:\n  enabled: false\n`)
  const photoDir = join(dir, 'data', 'photos')

  // A real clip, a second long, so the file is some KB and the ranges mean something.
  const made = join(dir, 'clip.mp4')
  execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15:duration=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', made])
  const clip = readFileSync(made)
  const name = `${createHash('sha256').update(clip).digest('hex')}.mp4`
  const size = clip.length

  await setup({
    ...builtApp,
    env: {
      WALLCAL_CONFIG_FILE: configFile,
      WALLCAL_DATA_DIR: join(dir, 'data'),
    },
  })

  mkdirSync(photoDir, { recursive: true })
  writeFileSync(join(photoDir, name), clip)

  const get = (range?: string, path = `/photos/${name}`) => fetch(path, { headers: range ? { Range: range } : {} })
  const bytes = async (response: Response) => Buffer.from(await response.arrayBuffer())

  it('sends the whole clip with its type, a long cache and Accept-Ranges when no range is asked', async () => {
    const response = await get()

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('video/mp4')
    expect(response.headers.get('accept-ranges')).toBe('bytes')
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect((await bytes(response)).equals(clip)).toBe(true)
  })

  it('sends the start of the clip for bytes=0-99', async () => {
    const response = await get('bytes=0-99')

    expect(response.status).toBe(206)
    expect(response.headers.get('content-range')).toBe(`bytes 0-99/${size}`)
    expect(response.headers.get('content-length')).toBe('100')
    expect(response.headers.get('content-type')).toBe('video/mp4')
    expect((await bytes(response)).equals(clip.subarray(0, 100))).toBe(true)
  })

  it('sends a stretch from the middle', async () => {
    const start = Math.floor(size / 2)
    const response = await get(`bytes=${start}-${start + 499}`)

    expect(response.status).toBe(206)
    expect(response.headers.get('content-range')).toBe(`bytes ${start}-${start + 499}/${size}`)
    expect((await bytes(response)).equals(clip.subarray(start, start + 500))).toBe(true)
  })

  it('sends the end of the clip for an open range and for a suffix range', async () => {
    const open = await get(`bytes=${size - 50}-`)
    expect(open.status).toBe(206)
    expect(open.headers.get('content-range')).toBe(`bytes ${size - 50}-${size - 1}/${size}`)
    expect((await bytes(open)).equals(clip.subarray(size - 50))).toBe(true)

    const suffix = await get('bytes=-50')
    expect(suffix.status).toBe(206)
    expect(suffix.headers.get('content-range')).toBe(`bytes ${size - 50}-${size - 1}/${size}`)
    expect((await bytes(suffix)).equals(clip.subarray(size - 50))).toBe(true)
  })

  it('cuts an end past the file back to its last byte', async () => {
    const response = await get(`bytes=${size - 10}-${size + 5000}`)

    expect(response.status).toBe(206)
    expect(response.headers.get('content-range')).toBe(`bytes ${size - 10}-${size - 1}/${size}`)
    expect((await bytes(response)).length).toBe(10)
  })

  it('is a 416 with the size when the range starts past the end', async () => {
    for (const range of [`bytes=${size}-`, `bytes=${size + 100}-${size + 200}`]) {
      const response = await get(range)
      expect(response.status, range).toBe(416)
      expect(response.headers.get('content-range'), range).toBe(`bytes */${size}`)
      expect((await bytes(response)).length, range).toBe(0)
    }
  })

  it('ignores a malformed range and one with several parts, and sends the whole clip', async () => {
    for (const range of ['bytes=abc', 'bytes=5-2', 'bytes=0-9,20-29']) {
      const response = await get(range)
      expect(response.status, range).toBe(200)
      expect((await bytes(response)).equals(clip), range).toBe(true)
    }
  })

  it('is a 404 for an mp4 that is not there, and for a name of the wrong shape', async () => {
    expect((await get(undefined, `/photos/${'0'.repeat(64)}.mp4`)).status).toBe(404)
    expect((await get(undefined, `/photos/${name.slice(0, 63)}.mp4`)).status).toBe(404)
    expect((await get(undefined, `/photos/${'0'.repeat(64)}.mov`)).status).toBe(404)
  })

  it('serves webp with ranges too', async () => {
    const webp = Buffer.from('RIFF....WEBPVP8 fake'.padEnd(200, '.'))
    const webpName = `${createHash('sha256').update(webp).digest('hex')}.webp`
    writeFileSync(join(photoDir, webpName), webp)

    const response = await get('bytes=0-9', `/photos/${webpName}`)

    expect(response.status).toBe(206)
    expect(response.headers.get('content-type')).toBe('image/webp')
    expect((await bytes(response)).equals(webp.subarray(0, 10))).toBe(true)
  })
})
