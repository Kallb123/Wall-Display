import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { CustomLayout, LayoutArrangement, LayoutComponent, LayoutOptions } from '../../shared/layouts'
import type { SpecialDaysResolution } from '../../shared/special-days'
import { fixtureEvents } from '../helpers/fixtureEvents'
import { fontsReady, playServer, settleWithArt } from './helpers'
import { specialDaysOn } from './fixtures/special-days'
import weather from './fixtures/weather.json' with { type: 'json' }

// The Classic day grid (PR 5.7d, architecture §4.6a and §4.8a, mocks 6a to 6f and
// 6p) at the frozen clock, Wed 28 Oct 2026. The grid is a layout component, so it
// is seen in a custom layout: one `days` pane is the full-screen grid. The harness
// shows every display's day grid in Classic (`styles`), without a pane option.

const events = fixtureEvents({ configFile: 'test/visual/config.visual.yaml' })

const row = (size: number, ...panes: [LayoutComponent, number][]): LayoutArrangement['rows'][number] => ({
  size,
  panes: panes.map(([component, paneSize]) => ({ component, size: paneSize })),
})

const layout = (id: string, landscape: LayoutArrangement, portrait: LayoutArrangement, options: LayoutOptions = {}): CustomLayout => ({
  id, name: id, landscape, portrait, options, created_at: '2026-10-01T09:00:00.000Z', updated_at: '2026-10-01T09:00:00.000Z',
})

/** A layout of one day grid, `rows` by `columns` from `start`, on both stages. */
function alone(id: string, rows: number, columns: number, start: 'today' | 'week', options: LayoutOptions = {}): CustomLayout {
  const arrangement = (): LayoutArrangement => ({ rows: [{ size: 1, panes: [{ component: 'days', size: 1, grid: { rows, columns, start } }] }] })
  return layout(id, arrangement(), arrangement(), options)
}

/**
 * A grid of 2 by 4 in a pane of about 1280 by 524 on the 2560 by 1440 stage:
 * half of the top row, which is 4 weights of 11 (a row's weight is at most 4, so
 * the 528 of mock 6p is not reachable). That is within a percent of
 * `MIN_DAY_TILE` (320 by 264) for each tile, so the grid is drawn flush at its
 * smallest, and scaled down by that percent.
 */
const smallest = layout(
  'days-smallest',
  { rows: [row(4, ['days', 1], ['agenda', 1]), row(4, ['week', 1]), row(3, ['week_parts', 1])] },
  { rows: [row(1, ['days', 1]), row(1, ['agenda', 1]), row(1, ['week', 1]), row(1, ['week_parts', 1])] },
)
smallest.portrait.rows[0]!.panes[0]!.grid = { rows: 2, columns: 4, start: 'today' }
smallest.landscape.rows[0]!.panes[0]!.grid = { rows: 2, columns: 4, start: 'today' }

interface Options { now?: Date, specialDays?: SpecialDaysResolution }

/** Opens `display` showing `shown` with its day grid in Classic, and waits for the page to be drawn. */
async function open(page: Page, display: string, shown: CustomLayout, { now, specialDays }: Options = {}) {
  await page.route('**/api/photos/next**', route => route.fulfill({ json: { photo: null } }))
  await playServer(page, { view: 'custom', layout: shown.id }, events, weather, { layouts: [shown], styles: { days: 'classic' }, now, specialDays })
  await page.goto(`/display?id=${display}`)
  await expect(page.getByTestId('custom-layout-view')).toBeVisible()
  await expect(page.getByTestId('stage')).toHaveAttribute('data-theme', display === 'kitchen' ? 'dark' : 'light')
  await settleWithArt(page)
  await fontsReady(page)
}

test.describe('landscape', () => {
  test('2 by 7 from the start of the week, light theme', async ({ page }) => {
    await open(page, 'hallway', alone('days-week', 2, 7, 'week'))

    await expect(page.getByTestId('day-grid-view')).toHaveAttribute('data-style', 'classic')
    await expect(page.getByTestId('day-tile')).toHaveCount(14)
    await expect(page.locator('[data-testid="day-tile"][data-today="true"]')).toHaveAttribute('data-date', '2026-10-28')
    // Monday and Tuesday are one veil, and the forecast starts on today.
    await expect(page.getByTestId('veil')).toHaveCount(1)
    await expect(page.getByTestId('day-weather').first()).toBeVisible()
    await expect(page).toHaveScreenshot('classic-days-light.png')
  })

  test('2 by 7, dark theme', async ({ page }) => {
    await open(page, 'kitchen', alone('days-week', 2, 7, 'week'))

    await expect(page).toHaveScreenshot('classic-days-dark.png')
  })

  test('the days before Halloween carry their tiles', async ({ page }) => {
    await open(page, 'hallway', alone('days-week', 2, 7, 'week'), { specialDays: specialDaysOn('2026-10-28') })

    await expect(page.locator('[data-testid="day-tile"][data-special="halloween"]')).toHaveAttribute('data-date', '2026-10-31')
    await expect(page.locator('[data-testid="day-tile"][data-special="isla-birthday"]')).toHaveAttribute('data-date', '2026-10-29')
    await expect(page.getByTestId('tile-art')).toHaveCount(2)
    await expect(page.getByTestId('greeting')).toHaveCount(0)
    await expect(page).toHaveScreenshot('classic-days-tiles-light.png')
  })

  test('Halloween takes over with its palette and no greeting', async ({ page }) => {
    await open(page, 'hallway', alone('days-week', 2, 7, 'week'), { now: new Date('2026-10-31T09:41:00Z'), specialDays: specialDaysOn('2026-10-31') })

    await expect(page.getByTestId('stage')).toHaveAttribute('data-palette', 'night')
    await expect(page.getByTestId('greeting')).toHaveCount(0)
    await expect(page).toHaveScreenshot('classic-days-takeover.png')
  })

  test('whole events coloured', async ({ page }) => {
    await open(page, 'hallway', alone('days-fill', 2, 7, 'week', { days: { fill_events: true } }))

    await expect(page.getByTestId('event').first()).toBeVisible()
    await expect(page).toHaveScreenshot('classic-days-fill.png')
  })

  test('a cell holds the lines its height allows', async ({ page }) => {
    await open(page, 'hallway', alone('days-week', 2, 7, 'week'))

    // Wednesday has five events and a 696px cell holds 17 lines, so all five are drawn with no "+N more":
    // four in its own cell, and Half term as a bar across the days from Monday to Friday.
    const wednesday = page.locator('[data-testid="day-tile"][data-date="2026-10-28"]')
    await expect(wednesday.getByTestId('tile-count')).toHaveText('5 events')
    await expect(wednesday.getByTestId('event')).toHaveCount(4)
    await expect(page.locator('[data-kind="bar"]').filter({ hasText: 'Half term' })).toHaveCount(1)
    await expect(wednesday.getByTestId('more')).toHaveCount(0)
  })
})

test.describe('smallest', () => {
  test('2 by 4 in a pane of 1280 by 528, flush', async ({ page }) => {
    await open(page, 'hallway', smallest)

    await expect(page.getByTestId('layout-pane-days')).toHaveCSS('width', '1280px')
    // Drawn on a stage of the minimum's height (264 a row), scaled by a hair, with no margin: the first cell sits in the pane's corner.
    const stage = page.getByTestId('layout-pane-days').locator('.virtual-stage')
    expect(Number(await stage.getAttribute('data-scale'))).toBeGreaterThan(0.98)
    const box = await page.locator('[data-testid="day-tile"]').first().boundingBox()
    expect(box!.x).toBe(0)
    expect(box!.y).toBe(0)
    expect(Math.abs(box!.height - 264 * Number(await stage.getAttribute('data-scale')))).toBeLessThan(1)
    // The cell holds four lines: today's five events are Half term's bar, two of its own and "+2 more".
    const today = page.locator('[data-testid="day-tile"][data-today="true"]')
    await expect(page.getByTestId('layout-pane-days').locator('[data-kind="bar"]').filter({ hasText: 'Half term' })).toHaveCount(1)
    await expect(today.getByTestId('event')).toHaveCount(2)
    await expect(today.getByTestId('more')).toHaveText('+2 more')
    await expect(page.getByTestId('layout-pane-days')).toHaveScreenshot('classic-days-smallest.png')
  })
})

test.describe('portrait', () => {
  test.use({ viewport: { width: 1440, height: 2560 } })

  test('4 by 2 from today, light theme', async ({ page }) => {
    await open(page, 'hallway', alone('days-portrait', 4, 2, 'today'))

    await expect(page.getByTestId('day-tile')).toHaveCount(8)
    await expect(page).toHaveScreenshot('classic-days-portrait-light.png')
  })

  test('4 by 2, dark theme', async ({ page }) => {
    await open(page, 'kitchen', alone('days-portrait', 4, 2, 'today'))

    await expect(page).toHaveScreenshot('classic-days-portrait-dark.png')
  })
})

test('a pane can keep the day grid in Soft', async ({ page }) => {
  await open(page, 'hallway', alone('days-soft', 2, 4, 'today', { days: { style: 'soft' } }))

  await expect(page.getByTestId('day-grid-view')).toHaveAttribute('data-style', 'soft')
})

test('counts from the day the remote pinned, keeping its start, with no today', async ({ page }) => {
  const grid = alone('days-week', 2, 7, 'week')
  await page.route('**/api/photos/next**', route => route.fulfill({ json: { photo: null } }))
  await playServer(page, { view: 'custom', layout: grid.id, days: '2026-11-12', days_set_at: '2026-10-28T09:41:00.000Z' }, events, weather, { layouts: [grid], styles: { days: 'classic' } })
  await page.goto('/display?id=hallway')
  await expect(page.getByTestId('custom-layout-view')).toBeVisible()

  // Thu 12 Nov is in the week of Mon 9 Nov.
  await expect(page.getByTestId('day-tile').first()).toHaveAttribute('data-date', '2026-11-09')
  await expect(page.getByTestId('day-tile').last()).toHaveAttribute('data-date', '2026-11-22')
  await expect(page.locator('[data-testid="day-tile"][data-today="true"]')).toHaveCount(0)
})
