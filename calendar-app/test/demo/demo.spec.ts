import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import sharp from 'sharp'
import type { DisplayState } from '../../shared/display'
import type { PhotoInfo } from '../../shared/photos'
import { resolutionRange, resolveSpecialDays } from '../../shared/special-days'
import type { SpecialDay, SpecialDayScene } from '../../shared/special-days'
import type { CalendarEvent } from '../../shared/types/events'
import { STARTER_SCENES } from '../../shared/starter-scenes'
import { fontsReady, playServer } from '../visual/helpers'
import type { PlayOptions } from '../visual/helpers'
import { DEMO_NOW, DEMO_TODAY, PHOTO_PATH, demoEvents, demoLayouts, demoPhoto, demoSchedules, demoStars, demoTiles, demoWeather } from './demo-data'

// The README's pictures: the real pages, showing the made-up family in
// demo-data.ts, saved to docs/images. See playwright.demo.config.ts for how to
// run it. The photos on the wall are drawn (scripts/draw-demo-photos.py).

const IMAGES = join(import.meta.dirname, '../../../docs/images')
const PHOTOS = join(import.meta.dirname, 'photos')
const STARTER_ART = join(import.meta.dirname, '../../server/assets/starter-scenes')

/** Saves what the page shows as docs/images/<name>.webp, `width` px across, in a dark frame with rounded corners like the monitor's or the phone's (`none` for a settings page). */
async function picture(page: Page, name: string, width: number, frame: 'wall' | 'phone' | 'none' = 'wall') {
  const border = { wall: 14, phone: 16, none: 0 }[frame]
  const radius = { wall: 22, phone: 64, none: 16 }[frame]
  const inner = await sharp(await page.screenshot({ animations: 'disabled' })).resize({ width: width - border * 2 }).toBuffer({ resolveWithObject: true })
  const size = { width, height: inner.info.height + border * 2 }
  const rounded = (w: number, h: number, r: number, fill: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${r}" fill="${fill}"/></svg>`)
  const screen = await sharp(inner.data)
    .ensureAlpha()
    .composite([{ input: rounded(inner.info.width, inner.info.height, radius - border, '#fff'), blend: 'dest-in' }])
    .png()
    .toBuffer()
  await mkdir(IMAGES, { recursive: true })
  await sharp(rounded(size.width, size.height, radius, frame === 'none' ? 'none' : '#1b1a19'))
    .composite([{ input: screen, left: border, top: border }])
    .webp({ quality: 88 })
    .toFile(join(IMAGES, `${name}.webp`))
}

/** Waits for the fonts, every image and the photo's fade, so the picture is of the finished page. */
async function finished(page: Page, photo = false) {
  await fontsReady(page)
  if (photo) await expect.poll(() => page.locator('[data-testid^="photo-layer-"].top').evaluate(image => getComputedStyle(image).opacity)).toBe('1')
  await expect.poll(() => page.evaluate(() => [...document.images].filter(image => image.getAttribute('src')).every(image => image.complete && image.naturalWidth > 0))).toBe(true)
  await page.waitForTimeout(400)
}

interface WallOptions extends PlayOptions {
  display?: 'kitchen' | 'hallway'
  portrait?: boolean
  photo?: PhotoInfo
  events?: CalendarEvent[]
}

/** Opens a display with the demo family's events, weather, layouts, stars and tiles. */
async function openWall(page: Page, state: Partial<DisplayState>, { display = 'kitchen', portrait = false, photo, events = demoEvents, ...options }: WallOptions = {}) {
  await playServer(page, state, events, options.now ? null : demoWeather, { now: DEMO_NOW, layouts: demoLayouts, stars: demoStars, tiles: demoTiles, ...options })
  await page.route('**/api/photos/next**', route => route.fulfill({ json: { photo: photo ?? null } }))
  await page.route(url => url.pathname.startsWith(PHOTO_PATH), route => route.fulfill({ path: join(PHOTOS, new URL(route.request().url()).pathname.slice(PHOTO_PATH.length)) }))
  await page.route(url => url.pathname.startsWith('/special-days/starter-'), async (route) => {
    const [, id, slot] = /^\/special-days\/starter-([a-z-]+?)-(tile|full|full-portrait|backdrop|backdrop-portrait)\.svg$/.exec(new URL(route.request().url()).pathname)!
    await route.fulfill({ path: join(STARTER_ART, id!, `${slot}.svg`), contentType: 'image/svg+xml' })
  })
  await page.goto(`/display?id=${display}${portrait ? '&orientation=portrait' : ''}`)
  await expect(page.getByTestId('stage')).toHaveAttribute('data-theme', display === 'hallway' ? 'dark' : 'light')
  // The photo frame on its own is the one picture with no event in it.
  if (state.layout !== 'photo-clock') await expect(page.getByTestId('event').first()).toBeVisible()
  await finished(page, photo !== undefined)
}

const custom = (layout: string): Partial<DisplayState> => ({ view: 'custom', layout })

/** Today as a special day on the starter scene `id`, for Isla. */
function starterToday(id: string, today: string) {
  const starter = STARTER_SCENES.find(candidate => candidate.id === id)!
  const art = (slot: string) => `starter-${id}-${slot}.svg`
  const scene: SpecialDayScene = {
    ...starter.scene,
    id,
    tile_art: art('tile'),
    full_art: art('full'),
    full_art_portrait: art('full-portrait'),
    backdrop_art: starter.backdrop ? art('backdrop') : null,
    backdrop_art_portrait: starter.backdrop ? art('backdrop-portrait') : null,
    updated_at: DEMO_NOW.toISOString(),
  }
  const [, month, day] = today.split('-').map(Number)
  const special: SpecialDay = {
    id: `${id}-day`, name: scene.name, month: month!, day: day!, year: null, repeat: 'yearly', scene_id: id,
    who: 'Isla', person_id: null, since_year: null, lead: null, lead_days: null, tile_art: null, takeover: null, takeover_lead: null, takeover_lead_days: null, animation: null, full_art: null, full_art_portrait: null,
    backdrop_art: null, backdrop_art_portrait: null, greeting: null, palette: null, extra_art: null, extra_art_portrait: null, updated_at: DEMO_NOW.toISOString(),
  }
  return resolveSpecialDays([special], [scene], { ...resolutionRange(today), today })
}

test.describe('the wall', () => {
  test('a layout with a photo, the week and Home Assistant tiles', async ({ page }) => {
    await openWall(page, custom('family-board'), { photo: demoPhoto('forest') })
    await picture(page, 'family-board', 1800)
  })

  test('the month', async ({ page }) => {
    await openWall(page, { view: 'month' })
    await picture(page, 'month', 1400)
  })

  test('the week, dark', async ({ page }) => {
    await openWall(page, { view: 'week' }, { display: 'hallway' })
    await picture(page, 'week-dark', 1400)
  })

  test('the agenda', async ({ page }) => {
    await openWall(page, { view: 'agenda' })
    await picture(page, 'agenda', 1400)
  })

  test('the week by part of day, in the classic style', async ({ page }) => {
    await openWall(page, { view: 'week_parts' }, { style: 'classic' })
    await picture(page, 'day-parts', 1400)
  })

  test('the photo frame', async ({ page }) => {
    await openWall(page, custom('photo-clock'), { photo: demoPhoto('lake') })
    await picture(page, 'photo-frame', 1800)
  })

  test('a message over a photo and the agenda', async ({ page }) => {
    await openWall(page, { ...custom('hallway'), overlay: { text: 'Leaving in ten minutes!', icon: 'bell', until: null } }, { display: 'hallway', photo: demoPhoto('dusk') })
    await picture(page, 'message', 1400)
  })

  test('star charts under the next few days', async ({ page }) => {
    await openWall(page, custom('stars-and-days'))
    await picture(page, 'stars', 1400)
  })

  test('a birthday', async ({ page }) => {
    // A quiet few days, so the panel is short and leaves room for the cake.
    const events = demoEvents.filter(({ start }) => start < '2026-06-10T14' || start >= '2026-06-14')
    await openWall(page, { view: 'month' }, { events, specialDays: starterToday('birthday', DEMO_TODAY) })
    await picture(page, 'birthday', 1400)
  })
})

test.describe('the wall in portrait', () => {
  test.use({ viewport: { width: 1440, height: 2560 } })

  test('the same layout, turned', async ({ page }) => {
    await openWall(page, custom('family-board'), { portrait: true, photo: demoPhoto('lake') })
    await picture(page, 'portrait', 800)
  })

  test('Christmas', async ({ page }) => {
    await openWall(page, { view: 'month' }, { portrait: true, now: new Date('2026-12-25T08:12:00Z'), specialDays: starterToday('christmas', '2026-12-25') })
    await picture(page, 'christmas', 800)
  })
})

test.describe('the remote', () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })

  async function openRemote(page: Page) {
    await page.route('**/api/remote', route => route.fulfill({ json: { pin_required: false } }))
    await page.route('**/photo-history**', route => route.fulfill({ json: { entries: [] } }))
    await playServer(page, { ...custom('family-board'), brightness: 80 }, demoEvents, demoWeather, { now: DEMO_NOW, layouts: demoLayouts, stars: demoStars })
    await page.goto('/remote?id=kitchen')
    await expect(page.getByTestId('connection-pill')).toHaveText('Connected')
    await finished(page)
  }

  test('its layouts', async ({ page }) => {
    await openRemote(page)
    await picture(page, 'remote', 600, 'phone')
  })

  test('giving stars', async ({ page }) => {
    await openRemote(page)
    await page.getByRole('heading', { name: 'Stars' }).evaluate(heading => window.scrollTo(0, heading.getBoundingClientRect().top + window.scrollY - 8))
    await finished(page)
    await picture(page, 'remote-stars', 600, 'phone')
  })

  test('sharing a photo', async ({ page }) => {
    await openRemote(page)
    await page.getByTestId('share-photo-input').setInputFiles([join(PHOTOS, 'lake.jpg'), join(PHOTOS, 'dusk.jpg')])
    await expect(page.getByTestId('share-thumb')).toHaveCount(2)
    await page.getByTestId('share-caption').fill('Hello from the lake!')
    await finished(page)
    await picture(page, 'remote-share', 600, 'phone')
  })
})

test.describe('the settings', () => {
  test.use({ viewport: { width: 1280, height: 960 }, deviceScaleFactor: 2 })

  async function openSettings(page: Page, tab: string) {
    await page.clock.setFixedTime(DEMO_NOW)
    await page.route('**/api/layouts', route => route.fulfill({ json: demoLayouts }))
    await page.route('**/api/schedules', route => route.fulfill({ json: demoSchedules }))
    await page.goto(`/settings/${tab}`)
  }

  /** Scrolls past the page's header, to the editor itself. */
  const showEditor = (page: Page, testid: string) => page.getByTestId(testid).evaluate(editor => window.scrollTo(0, editor.getBoundingClientRect().top + window.scrollY - 8))

  test('the layouts editor', async ({ page }) => {
    await openSettings(page, 'layouts')
    await expect(page.getByTestId('layout-editor')).toBeVisible()
    await showEditor(page, 'layout-editor')
    await finished(page)
    await picture(page, 'settings-layouts', 1400, 'none')
  })

  test('the schedules editor', async ({ page }) => {
    await openSettings(page, 'schedules')
    await expect(page.getByTestId('schedule-editor')).toBeVisible()
    await expect(page.getByTestId('schedule-now')).toContainText('Right now this shows')
    await showEditor(page, 'schedule-editor')
    await finished(page)
    await picture(page, 'settings-schedules', 1400, 'none')
  })
})
