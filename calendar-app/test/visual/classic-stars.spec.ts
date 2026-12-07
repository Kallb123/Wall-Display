import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { CustomLayout, LayoutArrangement, LayoutComponent, LayoutOptions } from '../../shared/layouts'
import type { SpecialDaysResolution } from '../../shared/special-days'
import type { StarChart } from '../../shared/stars'
import { fixtureEvents } from '../helpers/fixtureEvents'
import { fontsReady, playServer } from './helpers'
import { specialDaysOn } from './fixtures/special-days'
import weather from './fixtures/weather.json' with { type: 'json' }

// The Classic star chart (PR 5.7d, architecture §4.6a and §4.8b, mocks 6g to 6k and
// 6q) at the frozen clock, Wed 28 Oct 2026 (the week is 26 Oct to 1 Nov). The chart
// is a layout component, so it is seen in a custom layout: one `stars` pane is the
// full-screen chart. The harness shows every display's star chart in Classic.

const events = fixtureEvents({ configFile: 'test/visual/config.visual.yaml' })

const row = (size: number, ...panes: [LayoutComponent, number][]): LayoutArrangement['rows'][number] => ({
  size,
  panes: panes.map(([component, paneSize]) => ({ component, size: paneSize })),
})

const layout = (id: string, landscape: LayoutArrangement, portrait: LayoutArrangement, options: LayoutOptions = {}): CustomLayout => ({
  id, name: id, landscape, portrait, options, created_at: '2026-10-01T09:00:00.000Z', updated_at: '2026-10-01T09:00:00.000Z',
})

/** A layout of one star chart, its grid as [rows, columns] in each orientation. */
function alone(id: string, landscape: [number, number], portrait: [number, number], options: LayoutOptions = {}): CustomLayout {
  const arrangement = ([rows, columns]: [number, number]): LayoutArrangement => ({ rows: [{ size: 1, panes: [{ component: 'stars', size: 1, star_grid: { rows, columns } }] }] })
  return layout(id, arrangement(landscape), arrangement(portrait), options)
}

/**
 * A strip of three in a pane of about 2048 by 206 on the 2560 by 1440 stage: 4 of
 * 5 of the top row, which is 1 weight of 7 (a weight is at most 4, so the 1620 by
 * 208 of mock 6q is not reachable). That is within two percent of `MIN_STAR_TILE`
 * (540 by 208) for each card, so the chart is drawn flush at its smallest and
 * scaled down by that much.
 */
const smallest = layout(
  'stars-smallest',
  { rows: [row(1, ['stars', 4], ['agenda', 1]), row(3, ['week', 1]), row(3, ['week_parts', 1])] },
  { rows: [row(1, ['stars', 1]), row(1, ['agenda', 1]), row(1, ['week', 1]), row(1, ['week_parts', 1])] },
  { stars: { show_title: false } },
)
smallest.landscape.rows[0]!.panes[0]!.star_grid = { rows: 1, columns: 3 }
smallest.portrait.rows[0]!.panes[0]!.star_grid = { rows: 3, columns: 1 }

/**
 * A chart over a strip of agenda, for the takeover. A takeover only reaches a
 * layout that shows a calendar component (`layoutShowsCalendar`; the star chart
 * is not one), so a layout of the chart alone, as in mock 6k, has none.
 */
const withAgenda = layout(
  'stars-agenda',
  { rows: [row(3, ['stars', 1]), row(1, ['agenda', 1])] },
  { rows: [row(3, ['stars', 1]), row(1, ['agenda', 1])] },
)
withAgenda.landscape.rows[0]!.panes[0]!.star_grid = { rows: 1, columns: 3 }
withAgenda.portrait.rows[0]!.panes[0]!.star_grid = { rows: 3, columns: 1 }

const isla = { id: 'isla', name: 'Isla', initial: 'I', colour: '#BA7A9B' } as const
const theo = { id: 'theo', name: 'Theo', initial: 'T', colour: '#5F94B8' } as const
const poppy = { id: 'poppy', name: 'Poppy', initial: 'P', colour: '#917CB8' } as const

/** Isla a goal of 10 for the week (short of it), Theo a goal of 5 for the day (reached, one over), Poppy a goal of 20 for the week (a bar). */
const chart: StarChart = {
  people: [
    { ...isla, period: 'week', goal: 10 },
    { ...theo, period: 'day', goal: 5 },
    { ...poppy, period: 'week', goal: 20 },
  ],
  counts: {
    isla: { '2026-10-26': 3, '2026-10-27': 2, '2026-10-28': 2 },
    theo: { '2026-10-26': 5, '2026-10-27': 4, '2026-10-28': 6 },
    poppy: { '2026-10-26': 5, '2026-10-27': 4, '2026-10-28': 3 },
  },
}

/** The same on Saturday 31 October, for the takeover. */
const saturday: StarChart = {
  people: chart.people,
  counts: {
    isla: { '2026-10-26': 2, '2026-10-27': 1, '2026-10-28': 2, '2026-10-29': 1, '2026-10-30': 1, '2026-10-31': 0 },
    theo: { '2026-10-26': 5, '2026-10-27': 4, '2026-10-28': 6, '2026-10-29': 3, '2026-10-30': 5, '2026-10-31': 5 },
    poppy: { '2026-10-26': 3, '2026-10-27': 2, '2026-10-28': 3, '2026-10-29': 2, '2026-10-30': 2, '2026-10-31': 0 },
  },
}

interface Options { now?: Date, specialDays?: SpecialDaysResolution, stars?: StarChart }

/** Opens `display` showing `shown` with its star chart in Classic, and waits for the page to be drawn. */
async function open(page: Page, display: string, shown: CustomLayout, { now, specialDays, stars = chart }: Options = {}) {
  await page.route('**/api/photos/next**', route => route.fulfill({ json: { photo: null } }))
  await playServer(page, { view: 'custom', layout: shown.id }, events, weather, { layouts: [shown], styles: { stars: 'classic' }, now, specialDays, stars })
  await page.goto(`/display?id=${display}`)
  await expect(page.getByTestId('custom-layout-view')).toBeVisible()
  await expect(page.getByTestId('stage')).toHaveAttribute('data-theme', display === 'kitchen' ? 'dark' : 'light')
  await expect(page.getByTestId('star-card').first()).toBeVisible()
  await fontsReady(page)
  await page.evaluate(() => Promise.all([...document.images].map(image => image.decode().catch(() => {}))))
}

test.describe('landscape', () => {
  test('1 by 3, light theme', async ({ page }) => {
    await open(page, 'hallway', alone('stars', [1, 3], [3, 1]))

    await expect(page.getByTestId('star-chart-view')).toHaveAttribute('data-style', 'classic')
    await expect(page.getByTestId('star-card')).toHaveCount(3)
    // Theo has reached his goal: a band and a tick beside his name, no ring.
    await expect(page.locator('[data-testid="star-card"][data-person="theo"]')).toHaveAttribute('data-reached', 'true')
    await expect(page.locator('[data-testid="star-card"][data-person="theo"]').getByTestId('star-reached')).toBeVisible()
    await expect(page.locator('[data-testid="star-card"][data-person="isla"]').getByTestId('star-reached')).toHaveCount(0)
    // Poppy's goal is over ten, so a bar; the others are icons, Theo's with one over the goal.
    await expect(page.locator('[data-testid="star-card"][data-person="poppy"]').getByTestId('star-bar')).toBeVisible()
    await expect(page.locator('[data-testid="star-card"][data-person="theo"]').getByTestId('star-extra')).toHaveText('+1')
    await expect(page.getByTestId('greeting')).toHaveCount(0)
    await expect(page).toHaveScreenshot('classic-stars-light.png')
  })

  test('1 by 3, dark theme', async ({ page }) => {
    await open(page, 'kitchen', alone('stars', [1, 3], [3, 1]))

    await expect(page).toHaveScreenshot('classic-stars-dark.png')
  })

  test('Halloween takes over, with the greeting under the title (over a strip of agenda)', async ({ page }) => {
    await open(page, 'hallway', withAgenda, { now: new Date('2026-10-31T09:41:00Z'), specialDays: specialDaysOn('2026-10-31'), stars: saturday })

    await expect(page.getByTestId('stage')).toHaveAttribute('data-palette', 'night')
    await expect(page.getByTestId('layout-pane-stars').getByTestId('greeting')).toHaveText('Happy Halloween!')
    await expect(page).toHaveScreenshot('classic-stars-takeover.png')
  })

  test('a goal over ten is a bar and a goal reached a band', async ({ page }) => {
    const bars: StarChart = {
      people: [{ ...poppy, period: 'week', goal: 12 }, { ...isla, period: 'week', goal: 4 }],
      counts: { poppy: { '2026-10-26': 3, '2026-10-27': 4, '2026-10-28': 5 }, isla: { '2026-10-26': 2, '2026-10-27': 3 } },
    }
    await open(page, 'hallway', alone('stars-two', [1, 2], [2, 1]), { stars: bars })

    await expect(page.getByTestId('star-bar')).toHaveCount(1)
    await expect(page.getByTestId('star-reached')).toHaveCount(2)
    await expect(page).toHaveScreenshot('classic-stars-bar-reached.png')
  })
})

test.describe('smallest', () => {
  test('1 by 3 in a pane about 2048 by 206, flush and with no title', async ({ page }) => {
    await open(page, 'hallway', smallest)

    const pane = page.getByTestId('layout-pane-stars')
    await expect(pane).toHaveCSS('width', '2048px')
    const scale = Number(await pane.locator('.virtual-stage').getAttribute('data-scale'))
    expect(scale).toBeGreaterThan(0.97)
    // Flush: the first section sits in the pane's corner, and is the minimum card (208 tall) scaled.
    const box = await page.getByTestId('star-card').first().boundingBox()
    expect(box!.x).toBe(0)
    expect(box!.y).toBe(0)
    expect(Math.abs(box!.height - 208 * scale)).toBeLessThan(1)
    await expect(page.getByTestId('star-week')).toHaveCount(0)
    await expect(pane).toHaveScreenshot('classic-stars-smallest.png')
  })
})

test.describe('portrait', () => {
  test.use({ viewport: { width: 1440, height: 2560 } })

  test('3 by 1, light theme', async ({ page }) => {
    await open(page, 'hallway', alone('stars', [1, 3], [3, 1]))

    await expect(page.getByTestId('star-card')).toHaveCount(3)
    await expect(page).toHaveScreenshot('classic-stars-portrait-light.png')
  })

  test('3 by 1, dark theme', async ({ page }) => {
    await open(page, 'kitchen', alone('stars', [1, 3], [3, 1]))

    await expect(page).toHaveScreenshot('classic-stars-portrait-dark.png')
  })
})

test('a pane can keep the star chart in Soft', async ({ page }) => {
  await open(page, 'hallway', alone('stars-soft', [1, 3], [3, 1], { stars: { style: 'soft' } }))

  await expect(page.getByTestId('star-chart-view')).toHaveAttribute('data-style', 'soft')
})
