import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { CustomLayout, LayoutArrangement, LayoutComponent, LayoutOptions } from '../../shared/layouts'
import { fixtureEvents } from '../helpers/fixtureEvents'
import { fontsReady, playServer, settle, settleWithArt } from './helpers'
import type { PlayOptions } from './helpers'
import { specialDaysOn } from './fixtures/special-days'
import weather from './fixtures/weather.json' with { type: 'json' }

// The Classic month (PR 5.7a, mocks 1a, 1b, 5a to 5e and 6l, architecture §4.6a)
// at the frozen clock (Wed 28 Oct 2026, 09:41 in London), drawn from the same ICS
// fixtures and the same layout engine as the Soft month. The Soft month's
// pictures are in month.spec.ts, portrait.spec.ts and the others, which must not
// change. A Classic month is shown by the display's `styles` (playServer's
// option) or by a pane's `style` option.

const events = fixtureEvents({ configFile: 'test/visual/config.visual.yaml' })

const HALLOWEEN = new Date('2026-10-31T09:41:00Z')
const CLASSIC: PlayOptions = { styles: { month: 'classic' } }

const view = (page: Page) => page.getByTestId('month-view')
const today = (page: Page) => page.locator('[data-testid="day-tile"][data-today="true"]')

/** Whether the column's, the band's and the strip's rows were all drawn without being cut: nothing in a list overflows its box. */
async function listsFit(page: Page) {
  return page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-testid="panel"], [data-testid="next-days"] > *')].every(box => box.scrollHeight <= box.clientHeight + 1))
}

test.describe('landscape', () => {
  test('October 2026 with the weather, light theme (mock 1a)', async ({ page }) => {
    await playServer(page, { view: 'month' }, events, weather, CLASSIC)
    await page.goto('/display?id=hallway')
    await settle(page)

    await expect(page.getByTestId('stage')).toHaveAttribute('data-theme', 'light')
    await expect(view(page)).toHaveAttribute('data-style', 'classic')
    await expect(page.getByTestId('month-title')).toHaveText('October 2026')
    await expect(page.getByTestId('day-tile')).toHaveCount(35)
    await expect(today(page)).toHaveAttribute('data-date', '2026-10-28')
    await expect(page.getByTestId('today-number')).toHaveText('28')
    await expect(page.getByTestId('veil').first()).toBeAttached()
    await expect(page.getByTestId('weather-now')).toContainText('12°')
    await expect(page.getByTestId('weather-now')).toContainText('Rain')
    await expect(page.getByTestId('card-forecast')).toHaveCount(3)
    await expect(page.getByTestId('panel-day').first()).toHaveAttribute('data-date', '2026-10-28')
    await expect(page.getByTestId('panel-day').first()).toContainText('Today')
    expect(await listsFit(page)).toBe(true)
    await expect(page).toHaveScreenshot('classic-month-light.png')
  })

  test('October 2026 with the weather, dark theme (mock 1b)', async ({ page }) => {
    await playServer(page, { view: 'month' }, events, weather, CLASSIC)
    await page.goto('/display?id=kitchen')
    await settle(page)

    await expect(page.getByTestId('stage')).toHaveAttribute('data-theme', 'dark')
    await expect(view(page)).toHaveAttribute('data-style', 'classic')
    await expect(today(page)).toHaveAttribute('data-date', '2026-10-28')
    await expect(page.getByTestId('weather-card')).toBeVisible()
    expect(await listsFit(page)).toBe(true)
    await expect(page).toHaveScreenshot('classic-month-dark.png')
  })

  test('October 2026 with no weather leaves out the card, light theme', async ({ page }) => {
    await playServer(page, { view: 'month' }, events, null, CLASSIC)
    await page.goto('/display?id=hallway')
    await settle(page)

    await expect(view(page)).toHaveAttribute('data-style', 'classic')
    await expect(page.getByTestId('weather-card')).toHaveCount(0)
    await expect(page.getByTestId('weather-now')).toHaveCount(0)
    await expect(page.getByTestId('cell-weather')).toHaveCount(0)
    await expect(page.getByTestId('panel-day').first()).toHaveAttribute('data-date', '2026-10-28')
    expect(await listsFit(page)).toBe(true)
    await expect(page).toHaveScreenshot('classic-month-no-weather.png')
  })

  test('the forecast sits beside the dates of today and the days after it, never a past day', async ({ page }) => {
    await playServer(page, { view: 'month' }, events, weather, CLASSIC)
    await page.goto('/display?id=hallway')
    await settle(page)

    const dates = await page.getByTestId('cell-weather').evaluateAll(cells => cells.map(cell => cell.getAttribute('data-date')))
    expect(dates).toEqual(['2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01'])
  })

  test('the days before Halloween: Isla\'s birthday and the pumpkin tint their cells and show their art', async ({ page }) => {
    await playServer(page, { view: 'month' }, events, weather, { ...CLASSIC, specialDays: specialDaysOn('2026-10-28') })
    await page.goto('/display?id=hallway')
    await settleWithArt(page)

    await expect(page.getByTestId('stage')).not.toHaveAttribute('data-palette')
    await expect(page.locator('[data-testid="day-tile"][data-special="isla-birthday"]')).toHaveAttribute('data-date', '2026-10-29')
    await expect(page.locator('[data-testid="day-tile"][data-special="halloween"]')).toHaveAttribute('data-date', '2026-10-31')
    await expect(page.getByTestId('tile-art')).toHaveCount(2)
    await expect(page.getByTestId('greeting')).toHaveCount(0)
    await expect(page).toHaveScreenshot('classic-month-special-tiles.png')
  })

  test('Halloween takes over the Classic month: the night palette and the greeting above the card', async ({ page }) => {
    await playServer(page, { view: 'month' }, events, weather, { ...CLASSIC, now: HALLOWEEN, specialDays: specialDaysOn('2026-10-31') })
    await page.goto('/display?id=hallway')
    await settleWithArt(page)

    await expect(page.getByTestId('stage')).toHaveAttribute('data-palette', 'night')
    await expect(page.getByTestId('greeting')).toHaveText('Happy Halloween!')
    const greeting = (await page.getByTestId('greeting').boundingBox())!
    const card = (await page.getByTestId('weather-card').boundingBox())!
    expect(greeting.y + greeting.height).toBeLessThanOrEqual(card.y + 1)
    await expect(today(page)).toHaveAttribute('data-date', '2026-10-31')
    expect(await listsFit(page)).toBe(true)
    await expect(page).toHaveScreenshot('classic-month-takeover.png')
  })

  test('a pinned month changes the title and grid, and the column stays on today', async ({ page }) => {
    await playServer(page, { view: 'month', month: '2026-12' }, events, weather, CLASSIC)
    await page.goto('/display?id=hallway')
    await settle(page)

    await expect(page.getByTestId('month-title')).toHaveText('December 2026')
    await expect(page.getByTestId('day-tile')).toHaveCount(35)
    await expect(today(page)).toHaveCount(0)
    await expect(page.getByTestId('today-number')).toHaveCount(0)
    await expect(page.getByTestId('panel-day').first()).toHaveAttribute('data-date', '2026-10-28')
    await expect(page.getByTestId('panel-day').first()).toContainText('Today')
    await expect(page).toHaveScreenshot('classic-month-pinned.png')
  })
})

test.describe('portrait', () => {
  test.use({ viewport: { width: 1440, height: 2560 } })

  test('October 2026, light theme (mock 5a)', async ({ page }) => {
    await playServer(page, { view: 'month' }, events, weather, CLASSIC)
    await page.goto('/display?id=hallway')
    await settle(page)

    await expect(page.getByTestId('stage')).toHaveAttribute('data-orientation', 'portrait')
    await expect(view(page)).toHaveAttribute('data-style', 'classic')
    await expect(page.getByTestId('month-title')).toHaveText('October 2026')
    await expect(page.getByTestId('today-band')).toBeVisible()
    await expect(page.getByTestId('weather-card')).toBeVisible()
    await expect(page.getByTestId('day-tile')).toHaveCount(35)
    await expect(today(page)).toHaveAttribute('data-date', '2026-10-28')
    await expect(page.getByTestId('next-days').getByTestId('panel-day')).toHaveCount(3)
    await expect(page.getByTestId('veil').first()).toBeAttached()
    expect(await listsFit(page)).toBe(true)
    await expect(page).toHaveScreenshot('classic-month-portrait-light.png')
  })

  test('October 2026, dark theme (mock 5b)', async ({ page }) => {
    await playServer(page, { view: 'month' }, events, weather, CLASSIC)
    await page.goto('/display?id=kitchen')
    await settle(page)

    await expect(page.getByTestId('stage')).toHaveAttribute('data-theme', 'dark')
    await expect(page.getByTestId('today-band')).toBeVisible()
    expect(await listsFit(page)).toBe(true)
    await expect(page).toHaveScreenshot('classic-month-portrait-dark.png')
  })

  test('October 2026 with no weather: the band is today\'s list alone', async ({ page }) => {
    await playServer(page, { view: 'month' }, events, null, CLASSIC)
    await page.goto('/display?id=hallway')
    await settle(page)

    await expect(page.getByTestId('weather-card')).toHaveCount(0)
    await expect(page.getByTestId('today-band').getByTestId('panel-day')).toHaveAttribute('data-date', '2026-10-28')
    await expect(page).toHaveScreenshot('classic-month-portrait-no-weather.png')
  })

  test('the Halloween takeover in portrait (mock 5c)', async ({ page }) => {
    await playServer(page, { view: 'month' }, events, weather, { ...CLASSIC, now: HALLOWEEN, specialDays: specialDaysOn('2026-10-31') })
    await page.goto('/display?id=hallway')
    await settleWithArt(page)

    await expect(page.getByTestId('stage')).toHaveAttribute('data-palette', 'night')
    await expect(page.getByTestId('greeting')).toHaveText('Happy Halloween!')
    const greeting = (await page.getByTestId('greeting').boundingBox())!
    const card = (await page.getByTestId('weather-card').boundingBox())!
    expect(greeting.y + greeting.height).toBeLessThanOrEqual(card.y + 1)
    await expect(today(page)).toHaveAttribute('data-date', '2026-10-31')
    expect(await listsFit(page)).toBe(true)
    await expect(page).toHaveScreenshot('classic-month-portrait-takeover.png')
  })

  test('the days before Halloween show their art in the narrow cells', async ({ page }) => {
    await playServer(page, { view: 'month' }, events, weather, { ...CLASSIC, specialDays: specialDaysOn('2026-10-28') })
    await page.goto('/display?id=hallway')
    await settleWithArt(page)

    await expect(page.getByTestId('tile-art')).toHaveCount(2)
    await expect(page).toHaveScreenshot('classic-month-portrait-special-tiles.png')
  })
})

// The pane options (architecture §4.8): a layout of one pane gives the month the
// whole stage, so it is drawn as the full view with the option on.
const row = (size: number, ...panes: [LayoutComponent, number][]): LayoutArrangement['rows'][number] => ({
  size,
  panes: panes.map(([component, paneSize]) => ({ component, size: paneSize })),
})

const layout = (id: string, landscape: LayoutArrangement, portrait: LayoutArrangement, options: LayoutOptions = {}): CustomLayout => ({
  id,
  name: id,
  landscape,
  portrait,
  options,
  created_at: '2026-10-01T09:00:00.000Z',
  updated_at: '2026-10-01T09:00:00.000Z',
})

const monthAlone = (id: string, options: LayoutOptions) => layout(id, { rows: [row(1, ['month', 1])] }, { rows: [row(1, ['month', 1])] }, options)

/** Opens `display` showing `shown`, and waits for the panes to be drawn. */
async function open(page: Page, display: string, shown: CustomLayout, options: PlayOptions = {}) {
  await page.route('**/api/photos/next**', route => route.fulfill({ json: { photo: null } }))
  await playServer(page, { view: 'custom', layout: shown.id }, events, weather, { layouts: [shown], ...options })
  await page.goto(`/display?id=${display}`)
  await expect(page.getByTestId('custom-layout-view')).toBeVisible()
  await settle(page)
  await fontsReady(page)
}

test.describe('colour whole events', () => {
  const fill = monthAlone('classic-fill', { month: { style: 'classic', fill_events: true } })

  test('landscape: timed rows are flat strips in the person\'s fill, the lists stay plain (mock 5d)', async ({ page }) => {
    await open(page, 'hallway', fill)

    await expect(view(page)).toHaveAttribute('data-style', 'classic')
    const timed = page.locator('[data-kind="timed"]').first()
    await expect(timed).toHaveClass(/filled/)
    await expect(timed).toHaveCSS('border-top-left-radius', '8px')
    await expect(timed).toHaveCSS('height', '34px')
    await expect(page.locator('[data-kind="panel"].filled')).toHaveCount(0)
    await expect(page).toHaveScreenshot('classic-month-fill-light.png')
  })

  test('portrait (mock 5e)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 2560 })
    await open(page, 'hallway', fill)

    await expect(page.getByTestId('stage')).toHaveAttribute('data-orientation', 'portrait')
    await expect(page.locator('[data-kind="timed"]').first()).toHaveClass(/filled/)
    await expect(page).toHaveScreenshot('classic-month-fill-portrait.png')
  })

  test('with the initials off the strips lose their dots, and the bars keep theirs', async ({ page }) => {
    await open(page, 'hallway', monthAlone('classic-fill-bare', { month: { style: 'classic', fill_events: true, show_initials: false } }))

    await expect(page.locator('[data-kind="timed"] .dot')).toHaveCount(0)
    await expect(page.locator('[data-kind="bar"] .dot').first()).toBeVisible()
    await expect(page).toHaveScreenshot('classic-month-fill-no-dots.png')
  })
})

test.describe('the other pane options', () => {
  test('without the sidebar or the title the grid has the whole stage', async ({ page }) => {
    await open(page, 'hallway', monthAlone('classic-bare', { month: { style: 'classic', show_sidebar: false, show_title: false } }))

    await expect(page.getByTestId('panel')).toHaveCount(0)
    await expect(page.getByTestId('weather-card')).toHaveCount(0)
    await expect(page.getByTestId('month-title')).toHaveCount(0)
    await expect(page.getByTestId('day-tile')).toHaveCount(35)
    const grid = (await page.getByTestId('day-tile').last().boundingBox())!
    expect(grid.x + grid.width).toBeGreaterThan(2400)
    await expect(page).toHaveScreenshot('classic-month-no-sidebar.png')
  })

  test('without the sidebar a takeover\'s greeting sits in a row with the title', async ({ page }) => {
    await open(page, 'hallway', monthAlone('classic-bare-takeover', { month: { style: 'classic', show_sidebar: false } }), { now: HALLOWEEN, specialDays: specialDaysOn('2026-10-31') })

    await expect(page.getByTestId('greeting')).toHaveText('Happy Halloween!')
    await expect(page.getByTestId('month-title')).toBeVisible()
    await expect(page.getByTestId('panel')).toHaveCount(0)
    await expect(page).toHaveScreenshot('classic-month-no-sidebar-takeover.png')
  })

  test('wrapping titles and the locations use the room the lists have', async ({ page }) => {
    await open(page, 'hallway', monthAlone('classic-wrap', { month: { style: 'classic', wrap_titles: true, show_locations: true } }))

    await expect(page.locator('[data-testid="panel"] [data-wrap-item]').first()).toHaveAttribute('data-wrap', 'on')
    expect(await listsFit(page)).toBe(true)
    await expect(page).toHaveScreenshot('classic-month-wrap.png')
  })

  test('the forecast beside the dates can be turned off', async ({ page }) => {
    await open(page, 'hallway', monthAlone('classic-no-forecast', { month: { style: 'classic', weather_on_dates: false } }))

    await expect(page.getByTestId('cell-weather')).toHaveCount(0)
    await expect(page.getByTestId('weather-card')).toBeVisible()
  })
})

test.describe('the smallest pane (mock 6l)', () => {
  // A 1920 by 1080 pane is smaller than the month's minimum, so it is drawn on a stage 1300 high (2200 by 1300 is the minimum) and scaled down, with the fourth day left out of the list.
  const small = layout(
    'classic-small',
    { rows: [row(3, ['month', 3], ['agenda', 1]), row(1, ['week', 1])] },
    { rows: [row(3, ['month', 1]), row(1, ['agenda', 1], ['week', 1])] },
    { month: { style: 'classic' } },
  )

  test('fits whole days only, and nothing is cut', async ({ page }) => {
    await open(page, 'hallway', small)

    const pane = page.getByTestId('layout-pane-month')
    await expect(pane).toHaveCSS('width', '1920px')
    await expect(pane.locator('.virtual-stage')).toHaveCSS('height', '1300px')
    const days = await pane.getByTestId('panel-day').count()
    expect(days).toBeGreaterThanOrEqual(2)
    expect(days).toBeLessThan(4)
    expect(await listsFit(page)).toBe(true)
    await expect(pane).toHaveScreenshot('classic-month-smallest.png')
  })
})

test.describe('mixed styles', () => {
  const monthAndWeek = (id: string, options: LayoutOptions) => layout(
    id,
    { rows: [row(1, ['month', 3], ['week', 2])] },
    { rows: [row(1, ['month', 1]), row(1, ['week', 1])] },
    options,
  )

  test('a Classic month pane beside a Soft week pane on a Soft display', async ({ page }) => {
    await open(page, 'hallway', monthAndWeek('classic-beside-soft', { month: { style: 'classic' } }))

    await expect(page.getByTestId('layout-pane-month').getByTestId('month-view')).toHaveAttribute('data-style', 'classic')
    await expect(page.getByTestId('layout-pane-week').getByTestId('week-view')).toHaveAttribute('data-style', 'soft')
    await expect(page).toHaveScreenshot('classic-month-beside-soft-week.png')
  })

  test('a Soft month pane on a display whose month is Classic', async ({ page }) => {
    await open(page, 'hallway', monthAndWeek('soft-on-classic', { month: { style: 'soft' } }), { styles: { month: 'classic' } })

    await expect(page.getByTestId('layout-pane-month').getByTestId('month-view')).toHaveAttribute('data-style', 'soft')
    await expect(page.getByTestId('layout-pane-week').getByTestId('week-view')).toHaveAttribute('data-style', 'soft')
    await expect(page).toHaveScreenshot('soft-month-on-classic-display.png')
  })

  test('a month pane that follows a Classic display is Classic', async ({ page }) => {
    await open(page, 'hallway', monthAndWeek('follows-classic', {}), { styles: { month: 'classic' } })

    await expect(page.getByTestId('layout-pane-month').getByTestId('month-view')).toHaveAttribute('data-style', 'classic')
    await expect(page.getByTestId('layout-pane-week').getByTestId('week-view')).toHaveAttribute('data-style', 'soft')
  })
})
