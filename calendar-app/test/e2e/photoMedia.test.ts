import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, fetch, setup } from '@nuxt/test-utils/e2e'
import { photoResponseSchema } from '../../shared/photos'
import type { PhotoInfo } from '../../shared/photos'
import { builtApp } from '../helpers/builtApp'

// `GET /api/photos/next?media=1` and a video all the way through: a local folder
// with one photo and a clip made here with ffmpeg, and `videos: true`. The clip is
// transcoded in the background, so the tests ask until it is handed out. Skipped,
// with a message, without ffmpeg.
const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0
if (!hasFfmpeg) console.warn('[photoMedia] ffmpeg is not installed: the video tests are skipped')

describe.skipIf(!hasFfmpeg)('photos with ?media=1', async () => {
  const appDir = fileURLToPath(new URL('../..', import.meta.url))
  const dir = mkdtempSync(join(tmpdir(), 'wallcal-e2e-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const media = join(dir, 'media')
  mkdirSync(media)
  await sharp({ create: { width: 320, height: 180, channels: 3, background: '#4080c0' } }).jpeg().toFile(join(media, 'photo.jpg'))
  execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10:duration=1',
    '-pix_fmt', 'yuv420p', join(media, 'clip.mp4')])

  const devConfig = readFileSync(join(appDir, 'config.dev.yaml'), 'utf8')
  const beforePhotos = devConfig.slice(0, devConfig.search(/^photos:/m))
  expect(beforePhotos.length).toBeGreaterThan(0)
  const configFile = join(dir, 'config.yaml')
  writeFileSync(configFile, `${beforePhotos.replaceAll('file:./', `file:${appDir}/`)}photos:
  interval_seconds: 60
  local:
    path: ${media}
    videos: true
  video:
    max_height: 240
`)

  await setup({
    ...builtApp,
    env: {
      WALLCAL_CONFIG_FILE: configFile,
      WALLCAL_DATA_DIR: join(dir, 'data'),
    },
  })

  /** Asks for photos until one satisfies `done`; the clip is skipped until its transcode has finished. */
  async function until(query: string, done: (photo: PhotoInfo) => boolean): Promise<{ photo: PhotoInfo, body: Record<string, unknown> }> {
    for (let attempt = 0; attempt < 120; attempt++) {
      const body = await $fetch<{ photo: Record<string, unknown> | null }>(`/api/photos/next?display=hallway${query}`)
      const photo = body.photo && photoResponseSchema.parse(body).photo
      if (photo && done(photo)) return { photo, body: body.photo! }
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    throw new Error('the video was never handed out')
  }

  const OLD_KEYS = ['credit', 'height', 'id', 'orientation', 'provider', 'taken_at', 'url', 'width']

  it('hands out the video with its fields once it is transcoded, and serves it with Range', async () => {
    const { photo } = await until('&media=1', candidate => candidate.kind === 'video')

    expect(photo.id).toBe('local:clip.mp4')
    expect(photo.video_url).toMatch(/^\/photos\/[0-9a-f]{64}\.mp4$/)
    expect(photo.url).toMatch(/^\/photos\/[0-9a-f]{64}\.webp$/)
    expect(photo.duration_ms).toBeGreaterThan(800)
    expect(photo.duration_ms).toBeLessThan(1500)
    expect(photo.loop).toBe(false)
    expect([photo.width, photo.height, photo.orientation]).toEqual([320, 180, 'landscape'])

    const whole = await fetch(photo.video_url!)
    expect(whole.headers.get('content-type')).toBe('video/mp4')
    const size = (await whole.arrayBuffer()).byteLength
    const part = await fetch(photo.video_url!, { headers: { Range: 'bytes=0-99' } })
    expect(part.status).toBe(206)
    expect(part.headers.get('content-range')).toBe(`bytes 0-99/${size}`)
    expect((await part.arrayBuffer()).byteLength).toBe(100)
    const poster = await fetch(photo.url)
    expect(poster.headers.get('content-type')).toBe('image/webp')
  })

  it('says a photo is a photo with ?media=1', async () => {
    const { photo } = await until('&media=1', candidate => candidate.id === 'local:photo.jpg')

    expect(photo).toMatchObject({ kind: 'photo', video_url: null, duration_ms: null, loop: false })
  })

  it('answers exactly what it always did, a still, without ?media=1', async () => {
    const { photo, body } = await until('', candidate => candidate.id === 'local:clip.mp4')

    // The strict schema of a page loaded before the upgrade accepts it, and there are no new keys.
    expect(Object.keys(body).sort()).toEqual(OLD_KEYS)
    expect(photo.url).toMatch(/\.webp$/)
    for (const key of ['kind', 'video_url', 'duration_ms', 'loop']) expect(photo).not.toHaveProperty(key)

    const other = await until('', candidate => candidate.id === 'local:photo.jpg')
    expect(Object.keys(other.body).sort()).toEqual(OLD_KEYS)
  })
})
