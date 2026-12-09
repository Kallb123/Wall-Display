import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { photoResponseSchema } from '../../shared/photos'
import type { PhotoInfo } from '../../shared/photos'
import { fontsReady, playServer } from './helpers'
import events from './fixtures/events.json' with { type: 'json' }
import weather from './fixtures/weather.json' with { type: 'json' }

// Videos and animations on the display (PR 4.7, docs/photo-video-plan.md §4), at
// the frozen clock. The poster of a clip is an ordinary picture and the page
// draws it as it does any photo, so the pictures are the server's real renders
// of the fixture photos (test/fixtures/photos/). The clip itself is made here
// with ffmpeg into a temporary folder and served by the spec from a made-up
// /photos/<sha256>.mp4 name, so nothing binary is committed and the server needs
// no video of its own; the page is told its kind, length and whether it loops.
//
// These specs are about behaviour, read from the media element's own state and
// events: that a clip plays and holds its last frame, that the one on its way
// out is paused and then let go of (its `src` removed) so that only one is ever
// playing, that an animation loops, that the screen going off or the dimming
// reaching 0 releases the clip and the screen coming on starts it again, where a
// clip that is not the shape of the frame lies over its poster, and that the
// week and photo view plays it too. There are no baselines of a playing frame:
// which frame is on show at the moment of a screenshot is not stable. The only
// screenshot is of the poster alone, with reduced motion, which is what a phone
// or tablet that asks for less motion is shown and is steady.

const CLIP_SECONDS = 2
const LANDSCAPE = { width: 1280, height: 720, url: `/photos/${'a'.repeat(64)}.mp4` }
const PORTRAIT = { width: 720, height: 1280, url: `/photos/${'b'.repeat(64)}.mp4` }
const SECOND_LANDSCAPE = { width: 1280, height: 720, url: `/photos/${'c'.repeat(64)}.mp4` }

let folder = ''
const clips = new Map<string, Buffer>()
let ffmpegMissing = false

test.beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'wall-display-clips-'))
  try {
    for (const clip of [LANDSCAPE, PORTRAIT, SECOND_LANDSCAPE]) {
      const file = join(folder, `${clip.width}x${clip.height}-${clips.size}.mp4`)
      execFileSync('ffmpeg', [
        '-nostdin', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', `testsrc=size=${clip.width}x${clip.height}:rate=10:duration=${CLIP_SECONDS}`,
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', file,
      ], { stdio: 'pipe' })
      clips.set(clip.url, readFileSync(file))
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    ffmpegMissing = true
    console.warn('ffmpeg is not installed: the video specs are skipped')
  }
})

test.afterAll(() => {
  rmSync(folder, { recursive: true, force: true })
})

test.beforeEach(() => {
  test.skip(ffmpegMissing, 'ffmpeg is not installed, so there is no clip to play')
})

/** Serves each clip by its name, answering a Range request as a browser's media element makes one. */
async function serveClips(page: Page) {
  await page.route('**/photos/*.mp4', async (route) => {
    const body = clips.get(new URL(route.request().url()).pathname)
    if (!body) return route.fulfill({ status: 404 })
    const range = /^bytes=(\d*)-(\d*)$/.exec(route.request().headers().range ?? '')
    if (!range) return route.fulfill({ status: 200, body, headers: { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes' } })
    const start = range[1] ? Number(range[1]) : Math.max(0, body.length - Number(range[2]))
    const end = range[1] && range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1
    if (start >= body.length) return route.fulfill({ status: 416, headers: { 'Content-Range': `bytes */${body.length}` } })
    await route.fulfill({
      status: 206,
      body: body.subarray(start, end + 1),
      headers: { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${body.length}` },
    })
  })
}

/** The server's render of `id`, asked for on a display no spec shows, so the playlist of the one under test is not touched. */
async function photoNamed(request: APIRequestContext, id: string, orientation?: 'portrait'): Promise<PhotoInfo> {
  const seen: string[] = []
  // The pool is listed in the background at start-up, so the first answers may be empty.
  for (let attempt = 0; attempt < 40; attempt++) {
    const response = await request.get(`/api/photos/next?display=${orientation ? 'porch' : 'kitchen'}${orientation ? `&orientation=${orientation}` : ''}`)
    const { photo } = photoResponseSchema.parse(await response.json())
    if (photo?.id === id) return photo
    if (photo) seen.push(photo.id)
    else await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error(`The server never offered ${id}, only ${seen.join(', ')}`)
}

/** `poster` made into a video (or an animation) of `clip`, as the server's answer to `media=1` would have it. */
function movingItem(poster: PhotoInfo, clip: { url: string, width?: number, height?: number }, changes: Partial<PhotoInfo> = {}): PhotoInfo {
  return {
    ...poster,
    ...(clip.width && clip.height ? { width: clip.width, height: clip.height, orientation: clip.width >= clip.height ? 'landscape' as const : 'portrait' as const } : {}),
    kind: 'video',
    video_url: clip.url,
    duration_ms: CLIP_SECONDS * 1000,
    loop: false,
    ...changes,
  }
}

/** Makes the page's requests for a photo get the next of `items` (the last one again when they run out). Returns what was asked. */
async function answerWith(page: Page, items: PhotoInfo[]) {
  const asked: URL[] = []
  await page.route('**/api/photos/next**', async (route) => {
    asked.push(new URL(route.request().url()))
    await route.fulfill({ json: { photo: items[Math.min(asked.length, items.length) - 1] } })
  })
  return asked
}

/**
 * Keeps every <video> the page makes (they are made off screen, before they are
 * in the DOM) and, every few milliseconds, how many of them are playing, so a
 * test can say at most one ever was. Call before the page loads.
 */
async function watchVideos(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __videos: HTMLVideoElement[], __mostPlaying: number }
    w.__videos = []
    w.__mostPlaying = 0
    const create = document.createElement.bind(document) as (tag: string, options?: ElementCreationOptions) => HTMLElement
    document.createElement = ((tag: string, options?: ElementCreationOptions) => {
      const element = create(tag, options)
      if (tag.toLowerCase() === 'video') {
        w.__videos.push(element as HTMLVideoElement)
        // A short clip that plays once is over in 2 s, which a poll can miss, so note that it played.
        element.addEventListener('playing', () => element.setAttribute('data-has-played', ''))
      }
      return element
    }) as typeof document.createElement
    setInterval(() => {
      w.__mostPlaying = Math.max(w.__mostPlaying, w.__videos.filter(video => !video.paused && !video.ended).length)
    }, 10)
  })
}

const mostPlaying = (page: Page) => page.evaluate(() => (window as unknown as { __mostPlaying: number }).__mostPlaying)

/** Whether the clip is playing now: running, with a frame shown past the first. */
const isPlaying = (video: Locator) => video.evaluate((element) => {
  const media = element as HTMLVideoElement
  return !media.paused && !media.ended && media.currentTime > 0
})

/** Whether the clip has fired `playing` (needs `watchVideos`): for one that plays once and may be over before a poll looks. */
const hasPlayed = (video: Locator) => video.evaluate(element => element.hasAttribute('data-has-played'))

const hasSrc = (video: Locator) => video.evaluate(element => element.hasAttribute('src'))
const state = (video: Locator) => video.evaluate((element) => {
  const media = element as HTMLVideoElement
  return { paused: media.paused, ended: media.ended, time: media.currentTime, loop: media.loop, muted: media.muted, src: media.getAttribute('src') }
})

/** Waits for the poster on top to be drawn at full strength. */
async function posterShown(page: Page, index = 0) {
  await fontsReady(page)
  const layer = page.locator(`[data-testid="photo-layer-${index}"].top`)
  await expect(layer).toHaveCount(1)
  await expect.poll(() => layer.evaluate(image => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0)).toBe(true)
  await expect.poll(() => layer.evaluate(image => getComputedStyle(image).opacity)).toBe('1')
}

const SLOW = { timeout: 20_000 }

test('a video plays once over its poster and holds its last frame', async ({ page, request }) => {
  const poster = await photoNamed(request, 'local:sunset-landscape.jpg')
  const item = movingItem(poster, LANDSCAPE)
  await serveClips(page)
  await watchVideos(page)
  const asked = await answerWith(page, [item])
  await playServer(page, { view: 'photo' }, events, weather)
  await page.goto('/display?id=hallway')
  await posterShown(page)

  expect(asked[0]!.searchParams.get('media')).toBe('1')
  await expect(page.getByTestId('photo-layer-0')).toHaveAttribute('src', poster.url)
  const clip = page.getByTestId('photo-clip-0')
  await expect(clip).toHaveAttribute('data-kind', 'video')
  await expect(clip).toHaveClass(/top/)
  const video = clip.getByTestId('photo-video')
  await expect(video).toHaveCount(1)
  await expect(video).toHaveAttribute('src', item.video_url!)
  await expect.poll(() => hasPlayed(video), SLOW).toBe(true)
  expect(await state(video)).toMatchObject({ muted: true, loop: false })
  for (const attribute of ['muted', 'playsinline', 'disablepictureinpicture']) await expect(video).toHaveAttribute(attribute, '')

  // It plays to its end and stays there: still in the page, with its file, not looping round.
  await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).ended), SLOW).toBe(true)
  await page.waitForTimeout(1000)
  expect(await state(video)).toMatchObject({ paused: true, ended: true, src: item.video_url })
  expect((await state(video)).time).toBeGreaterThan(CLIP_SECONDS - 0.5)
  await expect(video).toHaveCount(1)
})

test('moving on to a photo pauses the clip as the fade starts and lets it go when the fade is over', async ({ page, request }) => {
  const video = movingItem(await photoNamed(request, 'local:sunset-landscape.jpg'), LANDSCAPE, { loop: true, duration_ms: null })
  const photo = await photoNamed(request, 'local:tall-portrait.jpg')
  await serveClips(page)
  await watchVideos(page)
  await answerWith(page, [video, photo])
  const server = await playServer(page, { view: 'photo' }, events, weather)
  await page.goto('/display?id=hallway')
  await posterShown(page)
  const old = page.getByTestId('photo-video')
  await expect.poll(() => isPlaying(old), SLOW).toBe(true)
  const handle = await old.elementHandle()

  server.sendPhotoNext()

  // The fade takes 1.5 s. The clip is paused as it starts, still with its file, and in the page.
  await expect(page.getByTestId('photo-layer-1')).toHaveAttribute('src', photo.url)
  await expect(page.getByTestId('photo-layer-1')).toHaveClass(/top/)
  expect(await handle!.evaluate(element => [(element as HTMLVideoElement).paused, element.isConnected])).toEqual([true, true])
  // Then it is let go of: no file, and out of the page with its box.
  await expect.poll(() => handle!.evaluate(element => element.isConnected), SLOW).toBe(false)
  expect(await handle!.evaluate(element => [element.hasAttribute('src'), (element as HTMLVideoElement).paused])).toEqual([false, true])
  await expect(page.getByTestId('photo-clip-0')).toHaveCount(0)
  await expect(page.getByTestId('photo-video')).toHaveCount(0)
  expect(await mostPlaying(page)).toBe(1)
})

test('a video moving on to another video: only the new clip plays afterwards, and never two at once', async ({ page, request }) => {
  const first = movingItem(await photoNamed(request, 'local:sunset-landscape.jpg'), LANDSCAPE, { loop: true })
  const second = movingItem(await photoNamed(request, 'local:tall-portrait.jpg'), SECOND_LANDSCAPE, { loop: true })
  await serveClips(page)
  await watchVideos(page)
  await answerWith(page, [first, second])
  const server = await playServer(page, { view: 'photo' }, events, weather)
  await page.goto('/display?id=hallway')
  await posterShown(page)
  const old = await page.getByTestId('photo-video').elementHandle()
  await expect.poll(() => isPlaying(page.getByTestId('photo-video')), SLOW).toBe(true)

  server.sendPhotoNext()

  await expect(page.getByTestId('photo-layer-1')).toHaveClass(/top/)
  // At the start of the fade the old one is paused (the new one waits for the fade to end).
  expect(await old!.evaluate(element => (element as HTMLVideoElement).paused)).toBe(true)
  await expect.poll(() => old!.evaluate(element => element.isConnected), SLOW).toBe(false)
  const next = page.getByTestId('photo-clip-1').getByTestId('photo-video')
  await expect(next).toHaveAttribute('src', second.video_url!)
  await expect.poll(() => isPlaying(next), SLOW).toBe(true)

  expect(await old!.evaluate(element => element.hasAttribute('src'))).toBe(false)
  await expect(page.getByTestId('photo-video')).toHaveCount(1)
  expect(await page.evaluate(() => [...document.querySelectorAll('video')].filter(video => !video.paused).length)).toBe(1)
  expect(await mostPlaying(page)).toBe(1)
})

test('an animation loops: it is still playing after its length', async ({ page, request }) => {
  const item = movingItem(await photoNamed(request, 'local:sunset-landscape.jpg'), LANDSCAPE, { kind: 'animation', loop: true, duration_ms: null })
  await serveClips(page)
  await answerWith(page, [item])
  await playServer(page, { view: 'photo' }, events, weather)
  await page.goto('/display?id=hallway')
  await posterShown(page)

  await expect(page.getByTestId('photo-clip-0')).toHaveAttribute('data-kind', 'animation')
  const video = page.getByTestId('photo-video')
  await expect.poll(() => isPlaying(video), SLOW).toBe(true)
  expect((await state(video)).loop).toBe(true)

  // Past its 2 s length it has wrapped round, and never ended.
  await video.evaluate(async (element) => {
    const media = element as HTMLVideoElement
    let wrapped = false
    let last = media.currentTime
    const until = performance.now() + 5000
    while (performance.now() < until && !wrapped) {
      await new Promise(resolve => setTimeout(resolve, 50))
      if (media.ended) throw new Error('the animation ended')
      if (media.currentTime < last) wrapped = true
      last = media.currentTime
    }
    if (!wrapped) throw new Error('the animation did not loop')
  })
  expect(await state(video)).toMatchObject({ paused: false, ended: false })
})

test('the screen off releases the clip and the screen on plays it again from the start', async ({ page, request }) => {
  const item = movingItem(await photoNamed(request, 'local:sunset-landscape.jpg'), LANDSCAPE, { loop: true })
  await serveClips(page)
  await answerWith(page, [item])
  const server = await playServer(page, { view: 'photo' }, events, weather)
  await page.goto('/display?id=hallway')
  await posterShown(page)
  const video = page.getByTestId('photo-video')
  await expect.poll(() => isPlaying(video), SLOW).toBe(true)

  await server.send({ view: 'photo', screen: 'off' })
  await expect.poll(() => hasSrc(video), SLOW).toBe(false)
  expect((await state(video)).paused).toBe(true)

  await server.send({ view: 'photo', screen: 'on' })
  await expect.poll(() => hasSrc(video), SLOW).toBe(true)
  await expect.poll(() => isPlaying(video), SLOW).toBe(true)
  // From near the start (the clip is 2 s and loops, so it can only have got a little way in).
  expect((await state(video)).time).toBeLessThan(1.5)
})

test('brightness 0 releases the clip as the screen off does, and a dim one does not', async ({ page, request }) => {
  const item = movingItem(await photoNamed(request, 'local:sunset-landscape.jpg'), LANDSCAPE, { loop: true })
  await serveClips(page)
  await answerWith(page, [item])
  const server = await playServer(page, { view: 'photo' }, events, weather)
  await page.goto('/display?id=hallway')
  await posterShown(page)
  const video = page.getByTestId('photo-video')
  await expect.poll(() => isPlaying(video), SLOW).toBe(true)

  await server.send({ view: 'photo', brightness: 30 })
  await page.waitForTimeout(500)
  expect(await hasSrc(video)).toBe(true)
  await expect.poll(() => isPlaying(video), SLOW).toBe(true)

  await server.send({ view: 'photo', brightness: 0 })
  await expect.poll(() => hasSrc(video), SLOW).toBe(false)
  expect((await state(video)).paused).toBe(true)

  await server.send({ view: 'photo', brightness: 100 })
  await expect.poll(() => isPlaying(video), SLOW).toBe(true)
})

test('a portrait clip on the landscape frame is drawn whole, over the picture of its blurred poster', async ({ page, request }) => {
  const poster = await photoNamed(request, 'local:tall-portrait.jpg')
  const item = movingItem(poster, PORTRAIT)
  await serveClips(page)
  await watchVideos(page)
  await answerWith(page, [item])
  await playServer(page, { view: 'photo' }, events, weather)
  await page.goto('/display?id=kitchen')
  await posterShown(page)
  const video = page.getByTestId('photo-video')
  await expect.poll(() => hasPlayed(video), SLOW).toBe(true)

  const stage = (await page.getByTestId('stage').boundingBox())!
  const box = (await video.boundingBox())!
  // As tall as the stage, centred, and as wide as a 720 by 1280 picture of that height.
  expect(Math.abs(box.height - stage.height)).toBeLessThanOrEqual(2)
  expect(Math.abs(box.width - stage.height * PORTRAIT.width / PORTRAIT.height)).toBeLessThanOrEqual(2)
  expect(Math.abs((box.x + box.width / 2) - (stage.x + stage.width / 2))).toBeLessThanOrEqual(2)
  expect(Math.abs((box.y + box.height / 2) - (stage.y + stage.height / 2))).toBeLessThanOrEqual(2)
  expect(box.width).toBeLessThan(stage.width / 2)
})

test('the week and photo view plays the clip in its photo pane', async ({ page, request }) => {
  const poster = await photoNamed(request, 'local:tall-portrait.jpg', 'portrait')
  const item = movingItem(poster, PORTRAIT)
  await serveClips(page)
  await watchVideos(page)
  const asked = await answerWith(page, [item])
  await playServer(page, { view: 'week_photo' }, events, weather)
  await page.goto('/display?id=hallway')
  await posterShown(page)

  expect(asked[0]!.searchParams.get('orientation')).toBe('portrait')
  expect(asked[0]!.searchParams.get('media')).toBe('1')
  const video = page.getByTestId('week-photo-photo-pane').getByTestId('photo-video')
  await expect(video).toHaveCount(1)
  await expect.poll(() => hasPlayed(video), SLOW).toBe(true)
  expect((await state(video)).muted).toBe(true)
  // The clip lies inside the pane, and a portrait clip in a pane that shape fills it.
  const pane = (await page.getByTestId('week-photo-photo-pane').boundingBox())!
  const box = (await video.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(pane.x - 1)
  expect(box.x + box.width).toBeLessThanOrEqual(pane.x + pane.width + 1)
  expect(box.height).toBeGreaterThan(pane.height * 0.9)
})

test('with prefers-reduced-motion a video is only its poster', async ({ page, request }) => {
  // The same display, theme and poster as the portrait photo in photo.spec.ts.
  const poster = await photoNamed(request, 'local:tall-portrait.jpg')
  const item = movingItem(poster, PORTRAIT)
  expect(item.orientation).toBe('portrait')
  await serveClips(page)
  await watchVideos(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await answerWith(page, [{ ...item, width: poster.width, height: poster.height, orientation: poster.orientation }])
  await playServer(page, { view: 'photo' }, events, weather)
  await page.goto('/display?id=kitchen')
  await posterShown(page)

  await expect(page.getByTestId('photo-layer-0')).toHaveAttribute('src', poster.url)
  await page.waitForTimeout(500)
  await expect(page.getByTestId('photo-video')).toHaveCount(0)
  await expect(page.getByTestId('photo-clip-0')).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { __videos: unknown[] }).__videos.length)).toBe(0)
  await expect(page.getByTestId('stage')).toHaveAttribute('data-theme', 'dark')
  await expect(page).toHaveScreenshot('reduced-motion-poster.png')
})
