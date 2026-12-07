import { expect, test } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'
import { photoResponseSchema } from '../../shared/photos'
import type { PhotoInfo } from '../../shared/photos'
import type { CustomLayout } from '../../shared/layouts'
import { fixtureEvents } from '../helpers/fixtureEvents'
import { fontsReady, playServer, settle, settleWithArt } from './helpers'
import { specialDaysOn } from './fixtures/special-days'
import weather from './fixtures/weather.json' with { type: 'json' }

// The Classic week (PR 5.7b, architecture §4.6a, mocks 5f to 5l and 6m) at the
// frozen clock (Wed 28 Oct 2026, 09:41 in London): the same layout as the Soft
// week, drawn with ruled day columns, one set of hour rules, dots in place of
// badges and flat blocks in the person's fill. The Soft week's pictures are in
// week.spec.ts and must not change. The week and photo view's week pane follows
// the week's style (`styles.week`).

const events = fixtureEvents({ configFile: 'test/visual/config.visual.yaml' })
const classic = { styles: { week: 'classic' as const } }

/** What marks the page as a Classic week, before a screenshot of it. */
async function expectClassicWeek(page: Page) {
  await expect(page.getByTestId('week-view')).toHaveAttribute('data-style', 'classic')
  await expect(page.locator('[data-testid="day-tile"][data-today="true"]')).toHaveAttribute('data-date', '2026-10-28')
  await expect(page.getByTestId('now-line')).toBeVisible()
  await expect(page.getByTestId('veil')).toHaveCount(1)
}

test('26 October to 1 November 2026, light theme (mock 5f)', async ({ page }) => {
  await playServer(page, { view: 'week' }, events, null, classic)
  await page.goto('/display?id=hallway')
  await settle(page)

  await expect(page.getByTestId('stage')).toHaveAttribute('data-theme', 'light')
  await expect(page.getByTestId('week-title')).toHaveText('26 October – 1 November 2026')
  await expectClassicWeek(page)
  await expect(page.getByTestId('day-tile')).toHaveCount(7)
  await expect(page.locator('[data-kind="block"]:not([data-tracks="1"])').first()).toBeVisible()
  // A dot in place of the badge, and no initials on the page.
  await expect(page.getByTestId('dots').first()).toBeVisible()
  await expect(page.locator('.badge')).toHaveCount(0)
  await expect(page).toHaveScreenshot('classic-week-light.png')
})

test('26 October to 1 November 2026, dark theme (mock 5g)', async ({ page }) => {
  await playServer(page, { view: 'week' }, events, null, classic)
  await page.goto('/display?id=kitchen')
  await settle(page)

  await expect(page.getByTestId('stage')).toHaveAttribute('data-theme', 'dark')
  await expectClassicWeek(page)
  await expect(page).toHaveScreenshot('classic-week-dark.png')
})

test('the Classic week with the weather: the high beside the date', async ({ page }) => {
  await playServer(page, { view: 'week' }, events, weather, classic)
  await page.goto('/display?id=hallway')
  await settle(page)

  // Wednesday to Sunday, as in the Soft week; Classic has room for the high only.
  await expect(page.getByTestId('day-weather')).toHaveCount(5)
  await expect(page.getByTestId('day-weather').first()).toHaveText('14°')
  await expectClassicWeek(page)
  await expect(page).toHaveScreenshot('classic-week-weather-light.png')
})

test('the days before Halloween carry their tint and art, light theme', async ({ page }) => {
  await playServer(page, { view: 'week' }, events, null, { ...classic, specialDays: specialDaysOn('2026-10-28') })
  await page.goto('/display?id=hallway')
  await settleWithArt(page)

  await expect(page.locator('[data-testid="day-tile"][data-special="halloween"]')).toHaveAttribute('data-date', '2026-10-31')
  await expect(page.locator('[data-testid="day-tile"][data-special="isla-birthday"]')).toHaveAttribute('data-date', '2026-10-29')
  await expect(page.getByTestId('tile-art')).toHaveCount(2)
  await expect(page.getByTestId('greeting')).toHaveCount(0)
  await expect(page).toHaveScreenshot('classic-week-tiles-light.png')
})

test('Halloween takes over the Classic week: the greeting is on a line under the title (mock 5j)', async ({ page }) => {
  const halloween = new Date('2026-10-31T09:41:00Z')
  await playServer(page, { view: 'week' }, events, null, { ...classic, now: halloween, specialDays: specialDaysOn('2026-10-31') })
  await page.goto('/display?id=hallway')
  await settleWithArt(page)

  await expect(page.getByTestId('stage')).toHaveAttribute('data-palette', 'night')
  await expect(page.getByTestId('greeting')).toHaveText('Happy Halloween!')
  await expect(page.locator('[data-testid="day-tile"][data-today="true"]')).toHaveAttribute('data-date', '2026-10-31')
  const title = (await page.getByTestId('week-title').boundingBox())!
  const greeting = (await page.getByTestId('greeting').boundingBox())!
  expect(greeting.y).toBeGreaterThanOrEqual(title.y + title.height)
  await expect(page).toHaveScreenshot('classic-week-takeover-halloween.png')
})

test.describe('portrait', () => {
  test.use({ viewport: { width: 1440, height: 2560 } })

  test('26 October to 1 November 2026, light theme (mock 5h)', async ({ page }) => {
    await playServer(page, { view: 'week' }, events, weather, classic)
    await page.goto('/display?id=hallway')
    await settle(page)

    await expect(page.getByTestId('stage')).toHaveAttribute('data-orientation', 'portrait')
    await expectClassicWeek(page)
    await expect(page).toHaveScreenshot('classic-week-portrait-light.png')
  })

  test('26 October to 1 November 2026, dark theme (mock 5i)', async ({ page }) => {
    await playServer(page, { view: 'week' }, events, weather, classic)
    await page.goto('/display?id=kitchen')
    await settle(page)

    await expect(page.getByTestId('stage')).toHaveAttribute('data-theme', 'dark')
    await expectClassicWeek(page)
    await expect(page).toHaveScreenshot('classic-week-portrait-dark.png')
  })

  test('the portrait week without any weather', async ({ page }) => {
    await playServer(page, { view: 'week' }, events, null, classic)
    await page.goto('/display?id=hallway')
    await settle(page)

    await expectClassicWeek(page)
    await expect(page.getByTestId('day-weather')).toHaveCount(0)
    await expect(page).toHaveScreenshot('classic-week-portrait-no-weather.png')
  })
})

// The week and photo view (mocks 5k and 5l): the week pane is the Classic week in
// its narrow layout with the short title, beside or under the photo.

/** The server's portrait render of `id`, asked for on a display no spec shows, so the playlist of the one under test is not touched. */
async function portraitPhotoNamed(request: APIRequestContext, id: string): Promise<PhotoInfo> {
  const seen: string[] = []
  // The pool is listed in the background at start-up, so the first answers may be empty.
  for (let attempt = 0; attempt < 40; attempt++) {
    const response = await request.get('/api/photos/next?display=porch&orientation=portrait')
    const { photo } = photoResponseSchema.parse(await response.json())
    if (photo?.id === id) return photo
    if (photo) seen.push(photo.id)
    else await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error(`The server never offered ${id}, only ${seen.join(', ')}`)
}

/** Makes the page's requests for a photo get `photo`. */
async function serve(page: Page, photo: PhotoInfo) {
  await page.route('**/api/photos/next**', route => route.fulfill({ json: { photo } }))
}

/** Waits for the photo to be drawn at full strength and for the week to be there, so a screenshot is of the finished page. */
async function shown(page: Page) {
  await settle(page)
  await fontsReady(page)
  const top = page.locator('[data-testid^="photo-layer-"].top')
  await expect(top).toHaveCount(1)
  await expect.poll(() => top.evaluate(image => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0)).toBe(true)
  await expect.poll(() => top.evaluate(image => getComputedStyle(image).opacity)).toBe('1')
}

test('the photo beside the Classic week (mock 5k)', async ({ page, request }) => {
  const photo = await portraitPhotoNamed(request, 'local:tall-portrait.jpg')
  await serve(page, photo)
  await playServer(page, { view: 'week_photo' }, events, weather, classic)
  await page.goto('/display?id=hallway')
  await shown(page)

  const pane = page.getByTestId('week-photo-week-pane')
  await expect(pane.getByTestId('week-view')).toHaveAttribute('data-style', 'classic')
  await expect(page.getByTestId('week-title')).toHaveText('26 Oct – 1 Nov This week')
  await expect(page.getByTestId('week-photo-photo-pane').getByTestId('photo-clock')).toHaveText('09:41')
  await expect(page).toHaveScreenshot('classic-week-photo-light.png')
})

test.describe('week and photo in portrait', () => {
  test.use({ viewport: { width: 1440, height: 2560 } })

  test('the photo over the Classic week (mock 5l)', async ({ page, request }) => {
    const photo = await portraitPhotoNamed(request, 'local:sunset-landscape.jpg')
    await serve(page, photo)
    await playServer(page, { view: 'week_photo' }, events, weather, classic)
    await page.goto('/display?id=hallway')
    await shown(page)

    await expect(page.getByTestId('week-photo-week-pane').getByTestId('week-view')).toHaveAttribute('data-style', 'classic')
    await expect(page).toHaveScreenshot('classic-week-photo-portrait-light.png')
  })
})

// The smallest week pane (mock 6m): the week's design minimum in portrait is
// 1000×1200, so a pane of about that size is drawn at its real size, not scaled.

const smallestPane: CustomLayout = {
  id: 'week-small',
  name: 'week-small',
  landscape: { rows: [{ size: 1, panes: [{ component: 'week', size: 2 }, { component: 'agenda', size: 3 }] }] },
  portrait: { rows: [{ size: 1, panes: [{ component: 'week', size: 1 }] }, { size: 1, panes: [{ component: 'agenda', size: 1 }] }] },
  options: { week: { style: 'classic' } },
  created_at: '2026-10-01T09:00:00.000Z',
  updated_at: '2026-10-01T09:00:00.000Z',
}

test('the smallest week pane, 1000×1200 and up (mock 6m)', async ({ page }) => {
  await playServer(page, { view: 'custom', layout: smallestPane.id }, events, weather, { layouts: [smallestPane] })
  await page.goto('/display?id=hallway')
  await settle(page)

  // 2 of 5 of the stage's width and all its height: the narrow week at about its minimum.
  const box = (await page.getByTestId('week-view').boundingBox())!
  expect(box.width).toBe(1024)
  expect(box.height).toBe(1440)
  await expect(page.getByTestId('week-view')).toHaveAttribute('data-style', 'classic')
  await expect(page.getByTestId('week-title')).toHaveText('26 Oct – 1 Nov This week')
  await expect(page).toHaveScreenshot('classic-week-smallest-pane.png')
})
